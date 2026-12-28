/**
 * Changing who is playing, once the evening has started.
 *
 * Every draw was fixed at the moment it was seeded, which is not how a social
 * night actually goes. Somebody turns up twenty minutes late. Somebody has to
 * leave after three rounds. Until now the only answer was to wipe the draw and
 * start again, losing everything already played — so in practice the answer was
 * to carry a player who was not there, and their matches simply never finished.
 *
 * Three things can happen, and they are not equally safe:
 *
 *   replace   somebody takes somebody else's place. The shape of the draw never
 *             changes — same field size, same slot, same group — so this works
 *             in every format, including the ones that derive each round from
 *             the last.
 *   withdraw  the field shrinks.
 *   add       the field grows.
 *
 * A group can take all three: everybody plays everybody, so a new entrant is
 * simply a match against each of the others, and somebody leaving takes only
 * the matches they have not played. A compass draw takes a replacement and
 * nothing else, because its bracket is exactly sixteen places.
 *
 * For the rotating formats the last two mean redrawing what has not been played, and a format can only
 * take that if its draw is a function of the field. An americano's is. A
 * mexicano's is. King of the court builds each round from who won on each rung
 * and winner court replays a queue from the order people were entered in;
 * neither has a draw to redraw, and both are refused with that reason rather
 * than half-done. So are the grouped formats, which need their halves to stay
 * the size they were entered as.
 *
 * Two rules hold throughout:
 *
 *   Nothing already played ever changes. A withdrawn player keeps every point
 *   they earned and stays in the standings, because those matches happened.
 *
 *   The round on court plays out. Changes take effect from the next one. The
 *   alternative is pulling matches off courts mid-round, and a round that is
 *   half-played cannot be redrawn without either replaying it or leaving
 *   somebody with two goes at it.
 */
import type { Prisma } from "@prisma/client";
import { generateAmericano } from "./americano";
import { isRotatingPartners, isDerivedRounds } from "../types";
import { formatSpec } from "./formats";
import { rebalanceCourts } from "./courts";
import { nameKeyOf, resolveMembers } from "../members";
import { openNextRotatingRound } from "./rotatingRounds";
import { swapInMatches } from "./standIns";
import { getScoringConfig } from "./config";
import { ensureDecider, removeUnplayedDecider } from "./decider";
import { ensureSemifinals, retractSemifinals } from "./qualify";
import { LineupRefusal, type ScoreChoice } from "./lineup";

type Tx = Prisma.TransactionClient;

export type FieldChange = "replace" | "withdraw" | "add";

/** The formats whose remaining rounds can simply be drawn again for a new field. */
const REDRAWABLE = new Set(["americano", "mexicano"]);

/** The formats made of groups where everybody plays everybody once. */
const GROUPS = new Set(["round-robin", "two-group"]);

/**
 * Why a format cannot take this change, or null when it can.
 *
 * Every message says what to do instead, because "not supported" in the middle
 * of an evening is not an answer anybody can act on.
 */
export function refuseFieldChange(format: string | undefined, change: FieldChange): string | null {
  // Replacing never changes the size or shape of the field — one name goes into
  // the slot another came out of — so every format can take it.
  if (change === "replace") return null;

  // A group is only a list of who plays whom, so it can take one more or fewer.
  if (GROUPS.has(format ?? "")) return null;

  if (!isRotatingPartners(format)) {
    const name = formatSpec(format ?? "compass").title;
    return `${name} fixes its fixtures when the draw is seeded, so nobody can be added or taken out of it. Give the place to somebody else, or retire their match and the opponent goes through.`;
  }

  if (format === "king-court") {
    return "King of the court draws each round from who won on each rung, so there is no spare place to put somebody and no way to leave a rung a player short. Replace somebody instead, or finish the night as it stands.";
  }
  if (format === "winner-court") {
    return "Winner court works out who is on next by replaying the queue from the order people were entered in, so changing that order would rewrite rounds that have already been played. Replace somebody instead.";
  }
  if (!REDRAWABLE.has(format ?? "")) {
    const name = formatSpec(format ?? "americano").title;
    return `${name} splits the field into halves that have to stay the size they were entered as, so it cannot take one more or one fewer. Replace somebody instead.`;
  }
  return null;
}

/** Players still in the draw, in the order the formats read them. */
export async function activeRoster(tx: Tx) {
  return tx.player.findMany({ where: { withdrawnAt: null }, orderBy: { seed: "asc" } });
}

/**
 * The first round nothing has happened in yet — where a change can take hold.
 *
 * A round that is under way cannot be redrawn. Half its matches may be played,
 * and drawing it again would either replay them or give four people a second go
 * at the same round. So the line is drawn after the last round that has been
 * touched at all, whether that means finished or merely started.
 */
async function firstUntouchedRound(tx: Tx): Promise<number> {
  const touched = await tx.match.findFirst({
    where: { bracket: "AM", OR: [{ status: "completed" }, { points: { some: {} } }] },
    orderBy: { round: "desc" },
    select: { round: true },
  });
  return (touched?.round ?? 0) + 1;
}

/**
 * Refuses while the player is still drawn into a round that is under way.
 *
 * Either they are on court with points already scored — in which case taking
 * them out from under it would leave a score attached to a pairing that no
 * longer exists — or they are waiting to play in a round that has partly
 * happened, which cannot be drawn again without replaying it. Both have the
 * same answer, and the app can already do it: retire that match, which ends it
 * and records why.
 */
async function guardRoundInProgress(tx: Tx, playerId: string, from: number): Promise<void> {
  const stuck = await tx.match.findFirst({
    where: {
      bracket: "AM",
      status: { not: "completed" },
      round: { lt: from },
      OR: [
        { player1Id: playerId },
        { player2Id: playerId },
        { player1PartnerId: playerId },
        { player2PartnerId: playerId },
      ],
    },
    select: { round: true },
  });
  if (stuck) {
    throw new Error(
      `That player is still drawn into round ${stuck.round}, which is under way. Finish or retire that match first, then try again.`
    );
  }
}

/**
 * What happens to a score when one of the people it belongs to is replaced.
 *
 * Keeping it is the usual answer — somebody is hurt at 9–7 and a friend plays on,
 * or the wrong name was on the screen all along — but it is never assumed.
 */
async function settleLiveScore(tx: Tx, playerId: string, scores: ScoreChoice | undefined): Promise<void> {
  const live = await tx.match.findFirst({
    where: {
      status: { not: "completed" },
      points: { some: {} },
      OR: [
        { player1Id: playerId },
        { player2Id: playerId },
        { player1PartnerId: playerId },
        { player2PartnerId: playerId },
      ],
    },
  });
  if (!live || scores === "keep") return;
  if (scores === undefined) {
    throw new LineupRefusal(
      "They are in the middle of a match. Keep its score for the person coming in, or start it again from 0–0?",
      "score-choice"
    );
  }
  await tx.pointEvent.deleteMany({ where: { matchId: live.id } });
  await tx.match.update({
    where: { id: live.id },
    data: { status: live.courtId ? "scheduled" : "ready", startedAt: null },
  });
}

/**
 * Which group a latecomer joins: the smaller one, or the only one there is.
 * Somebody coming back goes to the group they were in.
 */
async function groupFor(tx: Tx, format: string, was?: string): Promise<{ bracket: string; members: string[] }> {
  const brackets = was ? [was] : format === "two-group" ? ["GA", "GB"] : ["RR"];
  const rows = await tx.match.findMany({ where: { bracket: { in: brackets }, round: 1 } });
  const gone = new Set((await tx.player.findMany({ where: { withdrawnAt: { not: null } }, select: { id: true } })).map((p) => p.id));
  const groups = brackets.map((bracket) => ({
    bracket,
    members: [
      ...new Set(
        rows.filter((m) => m.bracket === bracket).flatMap((m) => [m.player1Id, m.player2Id].filter((x): x is string => !!x))
      ),
    ].filter((id) => !gone.has(id)),
  }));
  return groups.sort((a, b) => a.members.length - b.members.length)[0];
}

/** Takes back a play-off or semifinals nobody has started, because the group they came from is changing. */
async function reopenGroupStage(tx: Tx, format: string): Promise<void> {
  if (format === "two-group") await retractSemifinals(tx);
  else await removeUnplayedDecider(tx);
}

async function settleGroupStage(tx: Tx): Promise<void> {
  const config = await getScoringConfig(tx);
  await ensureDecider(tx, config);
  await ensureSemifinals(tx, config);
}

/**
 * Refuses a name that is already playing.
 *
 * It is easily done: the reply to the first tap is lost, the organiser taps
 * again, and the same person is in the group twice with a match against
 * themselves. Compared the way member names are, so "nora" is Nora.
 */
async function refuseTwice(tx: Tx, name: string, instead: string): Promise<void> {
  const key = nameKeyOf(name);
  const same = (await activeRoster(tx)).find((p) => nameKeyOf(p.name) === key);
  if (same) throw new Error(`${same.name} is already in this draw. ${instead}`);
}

/**
 * Somebody by this name who left earlier and whose place nobody has taken.
 *
 * They come back as themselves. A second row would split their evening over two
 * lines of the table and draw them again against people they have already played.
 */
async function whoLeft(tx: Tx, name: string) {
  const key = nameKeyOf(name);
  const left = await tx.player.findMany({ where: { withdrawnAt: { not: null }, replacedById: null } });
  return left.find((p) => nameKeyOf(p.name) === key) ?? null;
}

/** One more in the group: a match against everybody there they have not already played. */
async function joinGroup(tx: Tx, format: string, name: string) {
  await reopenGroupStage(tx, format);
  const back = await whoLeft(tx, name);
  const theirs = back
    ? await tx.match.findMany({ where: { round: 1, OR: [{ player1Id: back.id }, { player2Id: back.id }] } })
    : [];
  const met = new Set(theirs.flatMap((m) => [m.player1Id, m.player2Id]));
  const joining = await groupFor(tx, format, theirs[0]?.bracket);
  const group = { ...joining, members: joining.members.filter((id) => !met.has(id)) };
  const last = await tx.player.aggregate({ _max: { seed: true } });
  const player = back
    ? await tx.player.update({ where: { id: back.id }, data: { withdrawnAt: null } })
    : await tx.player.create({ data: { name, seed: (last._max.seed ?? -1) + 1 } });
  const top = await tx.match.aggregate({ where: { bracket: group.bracket, round: 1 }, _max: { posIndex: true } });
  let posIndex = (top._max.posIndex ?? -1) + 1;
  for (const opponent of group.members) {
    await tx.match.create({
      data: {
        bracket: group.bracket,
        round: 1,
        posIndex: posIndex++,
        player1Id: opponent,
        player2Id: player.id,
        status: "ready",
        readyAt: new Date(),
      },
    });
  }
  return { player, matches: group.members.length };
}

/** Somebody leaves a group. What they played stands; what they had left goes. */
async function leaveGroup(tx: Tx, format: string, player: { id: string; name: string }): Promise<number> {
  const mine = await tx.match.findMany({
    where: { OR: [{ player1Id: player.id }, { player2Id: player.id }] },
    include: { _count: { select: { points: true } } },
  });
  const live = mine.find((m) => m.status !== "completed" && m._count.points > 0);
  if (live) {
    throw new Error(
      `${player.name} is in the middle of a match${live.courtId ? ` on court ${live.courtId}` : ""}. Finish or retire that match first, then try again.`
    );
  }
  if (mine.some((m) => m.bracket === "SF" || m.bracket === "F" || (m.bracket === "RR" && m.round > 1))) {
    throw new Error(
      `${player.name} is already through to the deciding matches. Give the place to somebody else, or retire the match and the opponent goes through.`
    );
  }
  await reopenGroupStage(tx, format);
  const bracket = mine[0]?.bracket;
  const left = new Set(
    (await tx.match.findMany({ where: { bracket, round: 1 } }))
      .flatMap((m) => [m.player1Id, m.player2Id])
      .filter((id): id is string => !!id && id !== player.id)
  );
  const stillIn = await tx.player.count({ where: { id: { in: [...left] }, withdrawnAt: null } });
  const floor = format === "two-group" ? 2 : 3;
  if (stillIn < floor) {
    throw new Error(`Cannot take ${player.name} out. That would leave ${stillIn} in the group, and it needs at least ${floor}.`);
  }
  const gone = mine.filter((m) => m.status !== "completed").map((m) => m.id);
  await tx.match.deleteMany({ where: { id: { in: gone } } });
  return gone.length;
}

/**
 * Somebody takes somebody else's place.
 *
 * The incoming player is a new row rather than a rename, because the outgoing
 * one keeps their record: the matches they played are still theirs, and the
 * standings still say so. They inherit the same seed and the same group, so the
 * formats that read the roster in order see the field exactly as it was with a
 * different name in one slot.
 */
/**
 * `memberId` is resolved by the CALLER, above the transaction.
 *
 * `seedTournament` goes out of its way to do the same, and says why: on a
 * database where the members table has not been created the lookup fails, and a
 * failed statement inside a Postgres transaction poisons every statement after
 * it. `resolveMembers` swallows its own error and answers null, but the
 * connection is already aborted, so the `player.create` below fails and the
 * whole field change is refused — on exactly the installations the guard was
 * written to keep working.
 */
export async function replacePlayer(
  tx: Tx,
  outgoingId: string,
  name: string,
  memberId: string | null,
  scores?: ScoreChoice
) {
  const cfg = await tx.tournamentConfig.findUnique({ where: { id: "default" } });
  if (cfg?.status !== "active") throw new Error("No tournament is running.");
  const refusal = refuseFieldChange(cfg.format, "replace");
  if (refusal) throw new Error(refusal);

  const clean = name.trim().replace(/\s+/g, " ");
  if (!clean) throw new Error("The player coming in needs a name.");

  const outgoing = await tx.player.findUnique({ where: { id: outgoingId } });
  if (!outgoing) throw new Error("No such player in this draw.");
  if (outgoing.withdrawnAt) throw new Error(`${outgoing.name} has already left this event.`);

  // The same person, spelled properly. Nobody has changed places.
  if (nameKeyOf(clean) === nameKeyOf(outgoing.name)) {
    await tx.player.update({ where: { id: outgoingId }, data: { name: clean, memberId: memberId ?? outgoing.memberId } });
    return { incomingId: outgoingId, name: clean, replaced: outgoing.name, matches: 0, inherited: 0 };
  }
  await refuseTwice(tx, clean, "To put them in this place, trade places in Fix the line-up.");

  // Somebody can step in at any moment, including into a match on court. The
  // one thing that has to be asked is what happens to points already on it.
  await settleLiveScore(tx, outgoingId, scores);

  if (!isRotatingPartners(cfg.format)) {
    // One entrant is one place in the draw all evening, so the place itself
    // changes hands: the table, the bracket and whatever has been played stay
    // where they are. Splitting it in two would leave a group with one more
    // name in it than it has entrants.
    const played = await tx.match.count({
      where: { status: "completed", OR: [{ player1Id: outgoingId }, { player2Id: outgoingId }] },
    });
    await tx.player.update({ where: { id: outgoingId }, data: { name: clean, memberId } });
    const open = await tx.match.count({
      where: { status: { not: "completed" }, OR: [{ player1Id: outgoingId }, { player2Id: outgoingId }] },
    });
    return { incomingId: outgoingId, name: clean, replaced: outgoing.name, matches: open, inherited: played };
  }

  const incoming = await tx.player.create({
    data: {
      name: clean,
      // The same slot in the field: the derived formats read the roster in seed
      // order, and the stand-in has to land where the person they replaced was.
      seed: outgoing.seed,
      team: outgoing.team,
      pairGroup: outgoing.pairGroup,
      memberId,
    },
  });

  await tx.player.update({
    where: { id: outgoingId },
    data: { withdrawnAt: new Date(), replacedById: incoming.id },
  });

  const matches = await swapInMatches(tx, outgoingId, incoming.id, { bracket: "AM", status: { not: "completed" } });
  await rebalanceCourts(tx);

  return { incomingId: incoming.id, name: clean, replaced: outgoing.name, matches, inherited: 0 };
}

/**
 * Somebody leaves and nobody takes their place.
 *
 * Their record stands. Every round not yet drawn is drawn again for the field
 * that is left.
 */
export async function withdrawPlayer(tx: Tx, playerId: string) {
  const cfg = await tx.tournamentConfig.findUnique({ where: { id: "default" } });
  if (cfg?.status !== "active") throw new Error("No tournament is running.");
  const refusal = refuseFieldChange(cfg.format, "withdraw");
  if (refusal) throw new Error(refusal);

  const player = await tx.player.findUnique({ where: { id: playerId } });
  if (!player) throw new Error("No such player in this draw.");
  if (player.withdrawnAt) throw new Error(`${player.name} has already left this event.`);

  if (GROUPS.has(cfg.format)) {
    const dropped = await leaveGroup(tx, cfg.format, player);
    await tx.player.update({ where: { id: playerId }, data: { withdrawnAt: new Date() } });
    // Theirs may have been the last matches the group was waiting for.
    await settleGroupStage(tx);
    await rebalanceCourts(tx);
    return { name: player.name, remaining: (await activeRoster(tx)).length, redrawn: 0, dropped };
  }

  const remaining = (await activeRoster(tx)).length - 1;
  const invalid = formatSpec(cfg.format).validateField?.(remaining);
  if (invalid) throw new Error(`Cannot take ${player.name} out. ${invalid}`);

  const from = await firstUntouchedRound(tx);
  await guardRoundInProgress(tx, playerId, from);
  await tx.player.update({ where: { id: playerId }, data: { withdrawnAt: new Date() } });

  const redrawn = await redrawUnplayedRounds(tx, cfg.format, cfg.amRounds, from);
  // A redraw deletes the round that was open and, for a derived format, the
  // round it had already worked out. Something has to put one back, or the
  // change leaves a draw with nothing on court — so the next round is opened
  // here rather than waiting for a point to be scored that nobody can score.
  await openNextRotatingRound(tx);
  await rebalanceCourts(tx);
  return { name: player.name, remaining, redrawn };
}

/** Somebody arrives late and joins from the next round. */
/** `memberId` is resolved by the caller, above the transaction — see `replacePlayer`. */
export async function addPlayer(tx: Tx, name: string, memberId: string | null) {
  const cfg = await tx.tournamentConfig.findUnique({ where: { id: "default" } });
  if (cfg?.status !== "active") throw new Error("No tournament is running.");
  const refusal = refuseFieldChange(cfg.format, "add");
  if (refusal) throw new Error(refusal);

  const clean = name.trim().replace(/\s+/g, " ");
  if (!clean) throw new Error("The player joining needs a name.");

  await refuseTwice(tx, clean, "If this is somebody else, add a surname or an initial.");

  const roster = await activeRoster(tx);
  if (GROUPS.has(cfg.format)) {
    const joined = await joinGroup(tx, cfg.format, clean);
    if (memberId) await tx.player.update({ where: { id: joined.player.id }, data: { memberId } });
    await rebalanceCourts(tx);
    return { id: joined.player.id, name: clean, playing: roster.length + 1, redrawn: joined.matches };
  }
  const invalid = formatSpec(cfg.format).validateField?.(roster.length + 1);
  if (invalid) throw new Error(`Cannot bring ${clean} in. ${invalid}`);

  const last = await tx.player.aggregate({ _max: { seed: true } });
  const back = await whoLeft(tx, clean);
  const player = back
    ? await tx.player.update({ where: { id: back.id }, data: { withdrawnAt: null, memberId: memberId ?? back.memberId } })
    : await tx.player.create({ data: { name: clean, seed: (last._max.seed ?? -1) + 1, memberId } });

  const redrawn = await redrawUnplayedRounds(tx, cfg.format, cfg.amRounds, await firstUntouchedRound(tx));
  // A redraw deletes the round that was open and, for a derived format, the
  // round it had already worked out. Something has to put one back, or the
  // change leaves a draw with nothing on court — so the next round is opened
  // here rather than waiting for a point to be scored that nobody can score.
  await openNextRotatingRound(tx);
  await rebalanceCourts(tx);
  return { id: player.id, name: clean, playing: roster.length + 1, redrawn };
}

/**
 * Draws every round after the one on court again, for the field as it now is.
 *
 * The derived formats need nothing here — they work the next round out from the
 * roster when the current one finishes, so a changed roster is all it takes.
 * The pre-drawn ones hold their whole rotation as `pending` rows, which now
 * describe a field that no longer exists.
 *
 * One property is genuinely lost: an americano's rotation partners everyone
 * with everyone exactly once, and that can only hold across a single draw. The
 * rounds after a change are a fresh rotation over the new field, so a pairing
 * from before it may come round again. That is worth saying out loud, and the
 * control screen does.
 */
async function redrawUnplayedRounds(tx: Tx, format: string, amRounds: number, from: number): Promise<number> {
  // Everything from the first untouched round goes. Nothing played, nothing
  // started, and nothing in a round that is half-done is affected.
  await tx.match.deleteMany({ where: { bracket: "AM", round: { gte: from } } });
  if (isDerivedRounds(format)) return 0;

  const remaining = amRounds - from + 1;
  if (remaining <= 0) return 0;

  const roster = await activeRoster(tx);
  if (roster.length < 4) return 0;

  const fresh = generateAmericano(roster.length, remaining).matches;
  for (const m of fresh) {
    await tx.match.create({
      data: {
        bracket: "AM",
        round: from + m.round - 1,
        posIndex: m.posIndex,
        player1Id: roster[m.team1[0]].id,
        player1PartnerId: roster[m.team1[1]].id,
        player2Id: roster[m.team2[0]].id,
        player2PartnerId: roster[m.team2[1]].id,
        status: "pending",
        readyAt: null,
      },
    });
  }
  return fresh.length;
}

