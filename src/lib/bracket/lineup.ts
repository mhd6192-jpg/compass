/**
 * Putting the right people in a match after the draw has started.
 *
 * The draw used to be fixed the moment Start was pressed. If two pairs had been
 * put together wrongly, or the four people standing on a court were not the four
 * on the scoreboard, the only way through was to let the match run under the
 * wrong names and repair the record afterwards. This is the way through.
 *
 * Two moves cover every case:
 *
 *   swap    two people trade places. 1 v 2 and 3 v 4 becomes 1 v 3 and 2 v 4.
 *   place   somebody goes into one place, whoever was there making room.
 *
 * What "trading places" has to mean differs by draw, and getting it wrong would
 * quietly break the event:
 *
 *   A group plays everybody once. Simply writing 1 v 3 into the 1 v 2 row would
 *   leave the group with 1 v 3 twice and 1 v 2 never. So the row that already
 *   held 1 v 3 takes 1 v 2 in exchange, and the group still meets everybody.
 *
 *   A knockout round holds each entrant once, so two of them just change over.
 *
 *   A rotating round also holds each person once, but the formats with sides or
 *   halves only work while each pair is made up the right way, so there a
 *   person can only trade with somebody from the same side.
 *
 * Nothing is thrown away without being asked. A match with points on it is only
 * changed once the caller has said what happens to them: `keep`, because the
 * score was right and the names were wrong, or `reset`, because it was the wrong
 * match altogether.
 */
import type { Match, Prisma, PrismaClient } from "@prisma/client";
import { isMissingTable } from "../v2/reset";
import { followCourtMoves } from "../v2/server";
import { isRotatingPartners } from "../types";
import { rebalanceCourts } from "./courts";
import { ensureDecider, removeUnplayedDecider } from "./decider";
import { getScoringConfig } from "./config";
import { formatSpec } from "./formats";
import { ensureSemifinals, retractSemifinals } from "./qualify";

type Tx = Prisma.TransactionClient;

export type ScoreChoice = "keep" | "reset";

/** One place in the draw. `member` picks a person within a pair that changes every round. */
export interface PlaceRef {
  matchId: string;
  slot: 1 | 2;
  member?: 0 | 1;
  /**
   * Who the person asking could see there.
   *
   * Trading two places twice puts everybody back, and a phone on bad wifi does
   * send things twice. Saying who was there turns the second one into "already
   * done", and stops two people changing the same match from two phones without
   * either knowing.
   */
  holds?: string;
}

/**
 * A change that was refused on purpose.
 *
 * `code` is set for the refusals a person can answer on the spot. A match has
 * points on it and nobody has said whether they stay, or it is finished and
 * nobody has said the result should follow the new names. The screens turn those
 * into a question rather than an error.
 */
export class LineupRefusal extends Error {
  constructor(
    message: string,
    readonly code?: "score-choice" | "result-choice"
  ) {
    super(message);
  }
}

type PlaceField = "player1Id" | "player2Id" | "player1PartnerId" | "player2PartnerId";
type Row = Match & { points: number };

const MOVED_ON = "Somebody else has just changed this match. Have a look at who is in it now, then try again.";

const FIELDS: PlaceField[] = ["player1Id", "player2Id", "player1PartnerId", "player2PartnerId"];

function fieldOf(ref: PlaceRef): PlaceField {
  if (ref.member === 1) return ref.slot === 1 ? "player1PartnerId" : "player2PartnerId";
  return ref.slot === 1 ? "player1Id" : "player2Id";
}

/** Round one of a group, where everybody meets everybody once. */
function isGroupMatch(m: Pick<Match, "bracket" | "round">): boolean {
  return (m.bracket === "RR" && m.round === 1) || m.bracket === "GA" || m.bracket === "GB";
}

function peopleIn(m: Pick<Match, PlaceField>): string[] {
  return FIELDS.map((f) => m[f]).filter((x): x is string => !!x);
}

function samePair(m: Pick<Match, PlaceField>, a: string, b: string): boolean {
  return (m.player1Id === a && m.player2Id === b) || (m.player1Id === b && m.player2Id === a);
}

async function load(tx: Tx, matchId: string): Promise<Row> {
  const m = await tx.match.findUnique({ where: { id: matchId } });
  if (!m) throw new LineupRefusal("That match is no longer in the draw.");
  return { ...m, points: await tx.pointEvent.count({ where: { matchId } }) };
}

async function nameOf(tx: Tx, id: string): Promise<string> {
  return (await tx.player.findUnique({ where: { id }, select: { name: true } }))?.name ?? "that entrant";
}

async function hasLeft(tx: Tx, id: string | null): Promise<boolean> {
  if (!id) return false;
  return !!(await tx.player.findUnique({ where: { id }, select: { withdrawnAt: true } }))?.withdrawnAt;
}

/**
 * Checks somebody can go into a place before anything is written.
 *
 * A finished match may name a person who has since gone home, because that is
 * who played it. One still to be played may not: trading places between the two
 * would call somebody to court who is not in the building.
 */
async function guardArrival(tx: Tx, m: Row, field: PlaceField, id: string): Promise<void> {
  if (FIELDS.some((f) => f !== field && m[f] === id)) {
    throw new LineupRefusal(`${await nameOf(tx, id)} is already in that match.`);
  }
  if (m.status !== "completed" && (await hasLeft(tx, id))) {
    throw new LineupRefusal(`${await nameOf(tx, id)} has left this event, so they cannot go into a match that is still to be played.`);
  }
}

/** This player and everybody they are standing in for, however many times the place has changed hands. */
async function wholePlace(tx: Tx, id: string): Promise<string[]> {
  const ids = [id];
  for (;;) {
    const before = await tx.player.findMany({ where: { replacedById: { in: ids }, id: { notIn: ids } }, select: { id: true } });
    if (before.length === 0) return ids;
    ids.push(...before.map((p) => p.id));
  }
}

async function runningConfig(tx: Tx) {
  const cfg = await tx.tournamentConfig.findUnique({ where: { id: "default" } });
  if (!cfg || cfg.status === "setup") throw new LineupRefusal("No tournament is running.");
  return cfg;
}

/**
 * Settles what happens to the points before any names move.
 *
 * A finished match can be corrected but not reset: wiping a result is what undo
 * is for, and it also takes back whoever that result sent on.
 */
async function settleScore(tx: Tx, m: Row, choice: ScoreChoice | undefined, format: string): Promise<void> {
  if (m.status === "completed") {
    // Winner court belongs here too: the next pair on was worked out from it.
    if ((!isGroupMatch(m) && m.bracket !== "AM") || format === "winner-court") {
      throw new LineupRefusal("That result has already decided who plays next. Undo it first, then change who played.");
    }
    if (choice === undefined) {
      throw new LineupRefusal("That match is finished. Should its result go to the new names?", "result-choice");
    }
    if (choice === "reset") {
      throw new LineupRefusal("That match is finished. Undo its result first if it should be played again.");
    }
    return;
  }
  if (m.points === 0) return;
  if (choice === undefined) {
    throw new LineupRefusal("That match already has points on it. Keep the score, or start again from 0–0?", "score-choice");
  }
  if (choice === "keep") return;
  await tx.pointEvent.deleteMany({ where: { matchId: m.id } });
  await tx.match.update({
    where: { id: m.id },
    data: { status: m.courtId ? "scheduled" : "ready", startedAt: null },
  });
}

/**
 * Writes people into a match, carrying a finished result with the places.
 *
 * `winnerId` names a person, so on a finished match it has to follow the side
 * that won rather than keep pointing at whoever used to be standing there.
 */
async function writePlaces(tx: Tx, matchId: string, data: Partial<Record<PlaceField, string | null>>): Promise<void> {
  const before = await tx.match.findUniqueOrThrow({ where: { id: matchId } });
  const after = { ...before, ...data };
  const result =
    before.status === "completed" && before.winnerId
      ? before.winnerId === before.player1Id
        ? { winnerId: after.player1Id, loserId: after.player2Id }
        : { winnerId: after.player2Id, loserId: after.player1Id }
      : {};
  await tx.match.update({ where: { id: matchId }, data: { ...data, ...result } });
}

/**
 * Gives a group row the pairing it should have, by exchange.
 *
 * `free` lists the rows whose scores the caller has already settled; any other
 * row that would have to give up its pairing must be untouched.
 *
 * A meeting with somebody who has left is not handed on. It would put them back
 * into a match nobody can play, and the group would wait for it all night. That
 * row goes instead, as it did when they left, and its id is returned.
 */
async function giveGroupPairing(tx: Tx, rowId: string, want: [string, string], free: string[]): Promise<string | null> {
  const row = await tx.match.findUniqueOrThrow({ where: { id: rowId } });
  if (want[0] === want[1]) throw new LineupRefusal("That would leave somebody playing against themselves.");
  let removed: string | null = null;

  const gone = (await hasLeft(tx, want[0])) ? want[0] : (await hasLeft(tx, want[1])) ? want[1] : null;
  if (gone && row.status !== "completed") {
    throw new LineupRefusal(`${await nameOf(tx, gone)} has left this event, so they cannot go into a match that is still to be played.`);
  }

  if (!samePair(row, want[0], want[1])) {
    const rows = await tx.match.findMany({ where: { bracket: row.bracket, round: row.round } });
    const holder = rows.find((m) => m.id !== row.id && samePair(m, want[0], want[1]));
    const [a, b] = [await nameOf(tx, want[0]), await nameOf(tx, want[1])];
    if (!holder) {
      throw new LineupRefusal(
        gone
          ? `${await nameOf(tx, gone)} left before ${a} and ${b} could play, so there is no match between them.`
          : `${a} and ${b} are not in the same group, so there is no match between them.`
      );
    }
    if (!free.includes(holder.id)) {
      if (holder.status === "completed") throw new LineupRefusal(`${a} and ${b} have already played each other.`);
      if ((await tx.pointEvent.count({ where: { matchId: holder.id } })) > 0) {
        throw new LineupRefusal(`${a} and ${b} are already playing each other on court ${holder.courtId}.`);
      }
    }
    const leaver = (await hasLeft(tx, row.player1Id)) ? row.player1Id : (await hasLeft(tx, row.player2Id)) ? row.player2Id : null;
    if (leaver && holder.status !== "completed") {
      if ((await tx.pointEvent.count({ where: { matchId: holder.id } })) > 0) {
        throw new LineupRefusal(`${await nameOf(tx, leaver)} has left this event, so they cannot go into a match that is still being played.`);
      }
      await tx.match.delete({ where: { id: holder.id } });
      removed = holder.id;
    } else {
      await writePlaces(tx, holder.id, { player1Id: row.player1Id, player2Id: row.player2Id });
    }
  }
  await writePlaces(tx, rowId, { player1Id: want[0], player2Id: want[1] });
  return removed;
}

/** Two entrants change groups. Only possible while neither has played. */
async function exchangeGroups(tx: Tx, a: string, b: string): Promise<void> {
  const rows = await tx.match.findMany({ where: { bracket: { in: ["GA", "GB"] } } });
  for (const id of [a, b]) {
    const mine = rows.filter((m) => m.player1Id === id || m.player2Id === id);
    const started = await tx.pointEvent.count({ where: { matchId: { in: mine.map((m) => m.id) } } });
    if (started > 0 || mine.some((m) => m.status === "completed")) {
      throw new LineupRefusal(
        `${await nameOf(tx, id)} has already played in their group, so they cannot change groups. Trade places within the group instead.`
      );
    }
  }
  const other = (id: string | null) => (id === a ? b : id === b ? a : id);
  for (const m of rows) {
    if (![m.player1Id, m.player2Id].some((id) => id === a || id === b)) continue;
    await writePlaces(tx, m.id, { player1Id: other(m.player1Id), player2Id: other(m.player2Id) });
  }
}

/** The formats where a pair has to be made up a particular way. */
async function guardSides(tx: Tx, format: string, a: string, b: string): Promise<void> {
  const bySide = ["team-americano", "mixed-team-americano", "mixicano", "mixed-mexicano"].includes(format);
  if (!bySide) return;
  const [pa, pb] = [await tx.player.findUnique({ where: { id: a } }), await tx.player.findUnique({ where: { id: b } })];
  if (!pa || !pb || (pa.team === pb.team && pa.pairGroup === pb.pairGroup)) return;
  throw new LineupRefusal(
    `${pa.name} and ${pb.name} are on different sides, and ${formatSpec(format).title} pairs people by side. Trade with somebody on the same side.`
  );
}

/**
 * Winner court replays its queue from the entry order and the results so far, so
 * a person can only step out of the queue while there are no results to replay.
 */
async function tradeQueuePlaces(tx: Tx, onCourt: string, waiting: string): Promise<void> {
  if ((await tx.match.count({ where: { bracket: "AM", status: "completed" } })) > 0) {
    throw new LineupRefusal(
      "Winner court works out its queue from the results so far, so nobody can step out of it now. Substitute somebody instead."
    );
  }
  const a = await tx.player.findUniqueOrThrow({ where: { id: onCourt } });
  const b = await tx.player.findUniqueOrThrow({ where: { id: waiting } });
  // The queue is replayed by the names it was entered with and stand-ins are
  // put in afterwards, so the person who was replaced has to move as well.
  const [placeA, placeB] = [await wholePlace(tx, a.id), await wholePlace(tx, b.id)];
  await tx.player.updateMany({ where: { id: { in: placeA } }, data: { seed: b.seed } });
  await tx.player.updateMany({ where: { id: { in: placeB } }, data: { seed: a.seed } });
}

/**
 * Puts the courts right after names have moved.
 *
 * Nobody can be on two courts. Where a change would do that, a match that was
 * only waiting goes back to the queue, and one that nobody asked to change and
 * nobody has started gives up its court. Two matches that both have a claim are
 * a real clash, and that is refused with the court named.
 */
export async function settleCourts(tx: Tx, asked: string[]): Promise<string[]> {
  const rows = await tx.match.findMany({
    where: { status: { not: "completed" }, courtId: { not: null } },
    orderBy: { courtId: "asc" },
  });
  const started = new Set(
    (await tx.pointEvent.findMany({ where: { matchId: { in: rows.map((m) => m.id) } }, distinct: ["matchId"], select: { matchId: true } })).map(
      (p) => p.matchId
    )
  );
  const claim = (m: Match) => (started.has(m.id) ? 3 : asked.includes(m.id) ? 2 : 1);
  const order = [
    ...rows.filter((m) => m.courtSlot === "current").sort((a, b) => claim(b) - claim(a)),
    ...rows.filter((m) => m.courtSlot !== "current"),
  ];

  const seated = new Map<string, Match>();
  const bumped: string[] = [];
  for (const m of order) {
    // Even being queued behind their own match counts. It looks harmless, but a
    // court that falls empty takes whatever is queued elsewhere, and would call
    // them away from the match they are still playing.
    const clash = peopleIn(m).find((id) => seated.has(id));
    if (!clash) {
      for (const id of peopleIn(m)) seated.set(id, m);
      continue;
    }
    if (m.courtSlot === "current" && claim(m) > 1) {
      throw new LineupRefusal(`${await nameOf(tx, clash)} is already on court ${seated.get(clash)!.courtId}.`);
    }
    await tx.match.update({ where: { id: m.id }, data: { courtId: null, courtSlot: null, status: "ready" } });
    bumped.push(m.id);
  }
  return bumped;
}

/** A corrected group result can change who qualifies, so that is worked out again. */
async function reconsiderQualifiers(tx: Tx, format: string): Promise<void> {
  const config = await getScoringConfig(tx);
  if (format === "round-robin") {
    await removeUnplayedDecider(tx);
    await ensureDecider(tx, config);
  } else if (format === "two-group") {
    await retractSemifinals(tx);
    await ensureSemifinals(tx, config);
  }
}

/** Two people trade places. */
export async function swapPlaces(tx: Tx, a: PlaceRef, b: PlaceRef, scores?: ScoreChoice): Promise<string[]> {
  const cfg = await runningConfig(tx);
  const [ma, mb] = [await load(tx, a.matchId), await load(tx, b.matchId)];
  const [fa, fb] = [fieldOf(a), fieldOf(b)];
  const [ida, idb] = [ma[fa], mb[fb]];
  if (!ida || !idb) throw new LineupRefusal("One of those places is still waiting on an earlier result.");
  if (a.holds && b.holds) {
    if (ida === b.holds && idb === a.holds) return []; // already done, and asked for again
    if (ida !== a.holds || idb !== b.holds) throw new LineupRefusal(MOVED_ON);
  }
  if (ida === idb) throw new LineupRefusal("That is the same entrant in both places.");

  const inGroup = isGroupMatch(ma) && isGroupMatch(mb);
  if (ma.id !== mb.id && !inGroup) {
    // Anything that cannot be done is said before anybody is asked about scores.
    if (ma.bracket !== mb.bracket || ma.round !== mb.round) {
      throw new LineupRefusal("Those two are in different rounds. People can trade places within one round at a time.");
    }
    await guardArrival(tx, ma, fa, idb);
    await guardArrival(tx, mb, fb, ida);
  }

  const finished = ma.status === "completed" || mb.status === "completed";
  // The finished one asks first. One answer covers both matches, and "keep the
  // score" said about points on court must not quietly hand over a result.
  const [first, second] = mb.status === "completed" ? [mb, ma] : [ma, mb];
  await settleScore(tx, first, scores, cfg.format);
  if (second.id !== first.id) await settleScore(tx, second, scores, cfg.format);
  const touched = [...new Set([ma.id, mb.id])];

  if (ma.id === mb.id) {
    // Within one match nobody new arrives, so only the make-up of the pairs matters.
    if (ma.bracket === "AM" && a.slot !== b.slot) await guardSides(tx, cfg.format, ida, idb);
    await writePlaces(tx, ma.id, { [fa]: idb, [fb]: ida });
  } else if (inGroup) {
    if (ma.bracket !== mb.bracket) {
      await exchangeGroups(tx, ida, idb);
    } else {
      const want = (m: Row, slot: 1 | 2, incoming: string): [string, string] =>
        slot === 1 ? [incoming, m.player2Id!] : [m.player1Id!, incoming];
      const wantB = want(mb, b.slot, ida);
      const wantA = want(ma, a.slot, idb);
      // The finished one first. If the other was a meeting with somebody who has
      // since left, correcting the result removes it and there is nothing to give.
      const steps: Array<[string, [string, string]]> =
        mb.status === "completed" && ma.status !== "completed" ? [[mb.id, wantB], [ma.id, wantA]] : [[ma.id, wantA], [mb.id, wantB]];
      let removed: string | null = null;
      for (const [rowId, pair] of steps) {
        if (rowId === removed) continue;
        removed = (await giveGroupPairing(tx, rowId, pair, touched)) ?? removed;
        if (removed) touched.push(removed);
      }
    }
  } else {
    if (ma.bracket === "AM") await guardSides(tx, cfg.format, ida, idb);
    await writePlaces(tx, ma.id, { [fa]: idb });
    await writePlaces(tx, mb.id, { [fb]: ida });
  }

  if (finished) await reconsiderQualifiers(tx, cfg.format);
  const bumped = await settleCourts(tx, touched);
  const courted = await rebalanceCourts(tx);
  return [...new Set([...touched, ...bumped, ...courted])];
}

/**
 * Somebody goes into one place.
 *
 * If they are still to play in the same round this is a swap, which is what the
 * person asking means by it. Otherwise they come in off the bench.
 *
 * Somebody who has already played this round is on the bench too. They are
 * standing there free while a court is a player short, so they play again and
 * whoever is missing plays one fewer. The match they finished stays as it is.
 */
export async function placeEntrant(tx: Tx, at: PlaceRef, playerId: string, scores?: ScoreChoice): Promise<string[]> {
  const cfg = await runningConfig(tx);
  const m = await load(tx, at.matchId);
  const field = fieldOf(at);
  const outgoing = m[field];
  if (!outgoing) throw new LineupRefusal("That place is still waiting on an earlier result.");
  if (outgoing === playerId) return [];
  if (at.holds && at.holds !== outgoing) throw new LineupRefusal(MOVED_ON);

  const incoming = await tx.player.findUnique({ where: { id: playerId } });
  if (!incoming) throw new LineupRefusal("No such player in this draw.");
  if (incoming.withdrawnAt) throw new LineupRefusal(`${incoming.name} has left this event.`);

  let removed: string | null = null;
  if (isGroupMatch(m)) {
    // The opponent changes and nothing else: the group keeps every meeting.
    if (samePair(m, outgoing, playerId)) {
      return swapPlaces(tx, { matchId: m.id, slot: 1 }, { matchId: m.id, slot: 2 }, scores);
    }
    await settleScore(tx, m, scores, cfg.format);
    const elsewhere = await tx.match.findFirst({
      where: { bracket: { in: ["GA", "GB"], not: m.bracket }, OR: [{ player1Id: playerId }, { player2Id: playerId }] },
    });
    if (elsewhere) {
      await exchangeGroups(tx, outgoing, playerId);
    } else {
      const want: [string, string] = at.slot === 1 ? [playerId, m.player2Id!] : [m.player1Id!, playerId];
      removed = await giveGroupPairing(tx, m.id, want, [m.id]);
    }
    if (m.status === "completed") await reconsiderQualifiers(tx, cfg.format);
  } else {
    const round = await tx.match.findMany({ where: { bracket: m.bracket, round: m.round } });
    const others = round.filter((r) => r.id !== m.id);
    const held = [m, ...others.filter((r) => r.status !== "completed")].find((r) => peopleIn(r).includes(playerId));
    if (held) {
      const f = FIELDS.find((x) => held[x] === playerId)!;
      const from: PlaceRef = {
        matchId: held.id,
        slot: f.startsWith("player1") ? 1 : 2,
        member: f.endsWith("PartnerId") ? 1 : 0,
      };
      return swapPlaces(tx, { ...at, holds: undefined }, from, scores);
    }
    // A stand-in counts as the person they replaced. On the ladder that is the
    // same place, and it can only be on one rung.
    const place = cfg.format === "king-court" ? await wholePlace(tx, playerId) : [playerId];
    if ((m.bracket !== "AM" || cfg.format === "king-court") && others.some((r) => peopleIn(r).some((id) => place.includes(id)))) {
      throw new LineupRefusal(
        m.bracket === "AM"
          ? `${incoming.name} has already played this round, and King of the court moves people up or down on that result. Put a new name in instead.`
          : `${incoming.name} has already played this round. Put a new name in instead, or retire the match.`
      );
    }
    if (m.bracket !== "AM" && m.bracket !== "SF" && m.bracket !== "F" && m.bracket !== "RR") {
      throw new LineupRefusal(`${incoming.name} is not in this round of the draw. Trade places with somebody who is.`);
    }
    await settleScore(tx, m, scores, cfg.format);
    if (m.bracket === "AM") {
      await guardSides(tx, cfg.format, outgoing, playerId);
      if (cfg.format === "winner-court") await tradeQueuePlaces(tx, outgoing, playerId);
    }
    await writePlaces(tx, m.id, { [field]: playerId });
  }

  const bumped = await settleCourts(tx, [m.id]);
  const courted = await rebalanceCourts(tx);
  return [...new Set([m.id, ...(removed ? [removed] : []), ...bumped, ...courted])];
}

/** Longer than Prisma's default, for a slow database on a busy night. */
const PATIENT = { maxWait: 10_000, timeout: 20_000 };

/**
 * Runs a line-up change as one transaction, then lets the court TVs follow it.
 *
 * All or nothing, because a half-applied swap is a draw with somebody in two
 * places. The TVs are outside it on purpose: a database without the screen
 * tables must still be able to change a line-up.
 */
export async function changeLineup(client: PrismaClient, change: (tx: Tx) => Promise<string[]>): Promise<string[]> {
  const affected = await client.$transaction(change, PATIENT);
  try {
    await followCourtMoves(client, affected);
  } catch (e) {
    if (!isMissingTable(e)) throw e;
  }
  return affected;
}

/** Whether the draw is one where an entrant row stays the same all evening. */
export function hasFixedEntrants(format: string | undefined): boolean {
  return !isRotatingPartners(format);
}
