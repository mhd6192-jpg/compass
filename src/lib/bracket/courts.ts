import type { Prisma, PrismaClient } from "@prisma/client";
import { pickNextMatch, PlayerLoad } from "./pickNext";

type DB = PrismaClient | Prisma.TransactionClient;

/** Fallback only — the courts actually in play are whichever Court rows the
 * organiser selected at setup, read via `getCourtIds`. */
export const DEFAULT_COURT_IDS = [2, 3];

/** The courts this tournament is being played on, in order. Derived from the
 * Court table so an organiser can run on any set of courts (1 and 4, three
 * courts, etc.) without a code change. */
export async function getCourtIds(prisma: DB): Promise<number[]> {
  const rows = await prisma.court.findMany({ orderBy: { id: "asc" }, select: { id: true } });
  return rows.length ? rows.map((c) => c.id) : DEFAULT_COURT_IDS;
}

/** How much each player has played and when they last finished — drives the
 * rest-aware ordering in `pickNextMatch`, so the same pair doesn't get called
 * straight back onto a court after finishing. */
async function getPlayerLoad(prisma: DB): Promise<PlayerLoad> {
  const done = await prisma.match.findMany({
    where: { status: "completed" },
    select: { player1Id: true, player2Id: true, player1PartnerId: true, player2PartnerId: true, completedAt: true },
  });
  const lastFinishedAt = new Map<string, number>();
  const playedCount = new Map<string, number>();
  for (const m of done) {
    const t = m.completedAt ? m.completedAt.getTime() : 0;
    for (const pid of [m.player1Id, m.player2Id, m.player1PartnerId, m.player2PartnerId]) {
      if (!pid) continue;
      playedCount.set(pid, (playedCount.get(pid) ?? 0) + 1);
      lastFinishedAt.set(pid, Math.max(lastFinishedAt.get(pid) ?? 0, t));
    }
  }
  return { lastFinishedAt, playedCount };
}

/** Players currently tied up in a match that's on a court (current/next) or
 * already being played. In a single-elimination bracket a player can never
 * have two matches "ready" at once, so this never mattered before — but in a
 * round-robin, every match is ready from the moment the draw is seeded, so
 * without this check the same team could get double/triple-booked onto
 * multiple courts simultaneously. */
async function getBusyPlayerIds(prisma: DB): Promise<Set<string>> {
  // A completed match keeps its courtId (for history/display) even though the
  // court itself is free again — must exclude "completed" here, or a player's
  // very first finished match would mark them busy forever and no new match
  // could ever be scheduled for them.
  const busy = await prisma.match.findMany({
    where: { status: { not: "completed" }, courtId: { not: null } },
    select: { player1Id: true, player2Id: true, player1PartnerId: true, player2PartnerId: true },
  });
  const ids = new Set<string>();
  for (const m of busy) {
    // All four in an americano — a partner is just as unable to be on two
    // courts at once as the player whose name happens to be in player1Id.
    for (const pid of [m.player1Id, m.player2Id, m.player1PartnerId, m.player2PartnerId]) {
      if (pid) ids.add(pid);
    }
  }
  return ids;
}

/** How many matches of each bracket are currently sitting on a court, so the
 * picker can keep the two groups running side by side instead of stacking one. */
async function getBracketLoad(prisma: DB): Promise<Map<string, number>> {
  const rows = await prisma.match.findMany({
    where: { status: { not: "completed" }, courtId: { not: null } },
    select: { bracket: true },
  });
  const counts = new Map<string, number>();
  for (const r of rows) counts.set(r.bracket, (counts.get(r.bracket) ?? 0) + 1);
  return counts;
}

/**
 * Idempotent court-queue rebalance. Call after any state change that could
 * free a court slot or add a newly-ready match: a match completing, a match
 * becoming "ready" (both players known), or a manual reassignment.
 *
 * Rules: for each court, if "current" is empty, promote "next" into it. Then
 * fill any empty current/next slots (in court-id order) from the pool of
 * ready-and-unassigned matches, picking the pair that has rested longest
 * (see `pickNextMatch`) rather than strict FIFO.
 *
 * Returns the ids of matches whose courtId/courtSlot/status changed.
 */
export async function rebalanceCourts(prisma: DB): Promise<string[]> {
  const changed: string[] = [];
  const courtIds = await getCourtIds(prisma);

  for (const courtId of courtIds) {
    const current = await prisma.match.findFirst({ where: { courtId, courtSlot: "current" } });
    if (!current) {
      const next = await prisma.match.findFirst({ where: { courtId, courtSlot: "next" } });
      if (next) {
        await prisma.match.update({ where: { id: next.id }, data: { courtSlot: "current" } });
        changed.push(next.id);
      }
    }
  }

  // Slot-major, NOT court-major: give every court a live match before giving
  // any court a queued one. Filling court-by-court would stack both playable
  // matches onto court 2 (current + next) and leave court 3 standing empty —
  // which is exactly what happens in a small group where only two matches can
  // physically run at once.
  for (const slot of ["current", "next"] as const) {
    for (const courtId of courtIds) {
      const occupied = await prisma.match.findFirst({ where: { courtId, courtSlot: slot } });
      if (occupied) continue;

      const busy = await getBusyPlayerIds(prisma);
      const load = await getPlayerLoad(prisma);
      const bracketLoad = await getBracketLoad(prisma);
      const candidates = await prisma.match.findMany({
        where: { status: "ready", courtId: null },
        orderBy: { readyAt: "asc" },
      });
      const nextReady = pickNextMatch(candidates, busy, load, bracketLoad);
      if (!nextReady) continue;

      await prisma.match.update({
        where: { id: nextReady.id },
        data: { courtId, courtSlot: slot, status: "scheduled" },
      });
      changed.push(nextReady.id);
    }
  }

  // Last resort: a court with nothing to play, while another court is holding a
  // match parked in its "next" slot. Those two teams count as busy, so the ready
  // pool can't fill the empty court — the match has to be pulled across. Without
  // this a court stands idle for a whole match even though play is available.
  for (const courtId of courtIds) {
    const current = await prisma.match.findFirst({
      where: { courtId, courtSlot: "current", status: { not: "completed" } },
    });
    if (current) continue;

    const parked = await prisma.match.findFirst({
      where: { courtSlot: "next", status: { not: "completed" }, courtId: { not: courtId } },
      orderBy: { readyAt: "asc" },
    });
    if (!parked) continue;

    await prisma.match.update({
      where: { id: parked.id },
      data: { courtId, courtSlot: "current", status: parked.status === "ready" ? "scheduled" : parked.status },
    });
    changed.push(parked.id);
  }

  await stampCalled(prisma);
  return changed;
}

/**
 * Records when each match reached the front of a court, and forgets it again
 * when one is bumped off.
 *
 * Done in one pass at the end rather than at each of the four places a match
 * can become "current", so a path added later cannot forget to stamp it. Both
 * statements are guarded, so calling this repeatedly changes nothing.
 *
 * A completed match keeps its stamp: it is a record of when those four were
 * called, and the match is over either way.
 */
async function stampCalled(prisma: DB): Promise<void> {
  await prisma.match.updateMany({
    where: { courtSlot: "current", status: { not: "completed" }, calledAt: null },
    data: { calledAt: new Date() },
  });
  // `NOT: { courtSlot: "current" }` becomes `NOT (courtSlot = 'current')`, which
  // is SQL NULL — not TRUE — for a row whose slot is NULL, so it matched nothing
  // there. Every path that bumps a match fully off a court nulls the slot, so
  // exactly the matches this is meant to forget were the ones it skipped: they
  // kept a stamp from an earlier call, and since the statement above only stamps
  // a match whose `calledAt` is null, it was never refreshed either. A court
  // called a moment ago then read as long overdue and the board shouted for it.
  await prisma.match.updateMany({
    where: {
      calledAt: { not: null },
      status: { not: "completed" },
      OR: [{ courtSlot: null }, { courtSlot: { not: "current" } }],
    },
    data: { calledAt: null },
  });
}

/** A match nobody may quietly shove aside: it is being played right now. */
async function isUnderway(prisma: DB, match: { id: string; status: string }): Promise<boolean> {
  if (match.status === "in_progress") return true;
  // Belt and braces: trust the points themselves, not just the status flag.
  return (await prisma.pointEvent.count({ where: { matchId: match.id } })) > 0;
}

export interface ManualAssignOptions {
  /**
   * The match being pushed off this slot has points on it, and the person
   * changing it has said those points are to be thrown away.
   *
   * This is the "wrong match" case, and it is common: the queue called one
   * pairing, the club sent another out, and the coach scored the four people in
   * front of them against whatever names the console showed. Until this existed
   * the only way out was to finish or retire a match nobody was playing, which
   * puts a false result into the standings — so on the night it was done by
   * hand in the database. The default is still to refuse: wiping a score must
   * be something a person asked for, never a side effect of tapping a match.
   */
  resetScore?: boolean;
}

/**
 * Manual override: place `matchId` onto `courtId`/`slot`. If that slot is
 * already occupied, the two matches swap positions (or the displaced match
 * is bumped back into the open queue if the moved match had no prior court).
 *
 * Refuses anything that would put a team in two places at once, court a match
 * whose players aren't decided yet, or bump a match that is already being
 * played. That last one is the important one: a coach reaching for "change the
 * match" because someone is late must never be able to take a live match off
 * its court by accident — so a part-scored match is only ever bumped when the
 * caller passes `resetScore`, which wipes it back to 0–0 as it goes. Relocating
 * a live match to a *free* slot is still allowed — that is a real need when a
 * court has to be abandoned.
 *
 * "Two places at once" means two courts at once. A team that is merely queued
 * behind another court's match is not on that court yet, and refusing the move
 * because of it made most swaps impossible on a small night: with two courts,
 * the queue holds a match for nearly every team. When a match is put on the
 * front of a court, anything queued for its teams elsewhere goes back to the
 * open queue instead, and the rebalance after the move fills that slot with
 * somebody free.
 */
export async function manualAssignCourt(
  prisma: DB,
  matchId: string,
  courtId: number,
  slot: "current" | "next",
  opts: ManualAssignOptions = {}
): Promise<string[]> {
  const source = await prisma.match.findUniqueOrThrow({ where: { id: matchId } });
  if (source.status === "completed") {
    throw new Error("Cannot reassign a completed match");
  }
  if (!source.player1Id || !source.player2Id) {
    throw new Error("This match is still waiting on an earlier result — it cannot be put on a court yet.");
  }
  // A rotating format draws every round at seeding time with both sides already
  // known, and lets them out one at a time — so "both players known" does not
  // mean "playable". Without this, a later round could be put on a court, and
  // because the status ternary below only promotes `ready`, it would sit there
  // as `pending` while taking points: invisible to the round gating, which then
  // never opens the round it belongs to.
  if (source.status === "pending") {
    throw new Error("That round has not been let out yet — finish the round on court first.");
  }

  // A manual move must not put a team onto two courts at once. Ignore the
  // match being moved, and the one it is about to displace (that one is either
  // swapping into this match's old slot or going back to the queue).
  const displacedCheck = await prisma.match.findFirst({ where: { courtId, courtSlot: slot } });
  // Every person on this side of the move, against every person already out
  // there: in an americano both are pairs of individuals, so checking only the
  // two "player" columns would let a partner be sent to a second court.
  const sourcePlayers = [
    source.player1Id,
    source.player2Id,
    source.player1PartnerId,
    source.player2PartnerId,
  ].filter((x): x is string => !!x);
  const sharesATeam = sourcePlayers.flatMap((pid) => [
    { player1Id: pid },
    { player2Id: pid },
    { player1PartnerId: pid },
    { player2PartnerId: pid },
  ]);
  const movingIds = [source.id, ...(displacedCheck ? [displacedCheck.id] : [])];
  // Onto the front of a court, only a team that is actually out on one blocks
  // the move: a match in another court's "current" slot, or one already being
  // played wherever it sits. Into a "next" slot the old strict rule stays — a
  // team queued twice would be called to two courts by the time either is free.
  const conflict = await prisma.match.findFirst({
    where: {
      status: { not: "completed" },
      courtId: { not: null },
      id: { notIn: movingIds },
      AND: [
        { OR: sharesATeam },
        ...(slot === "current" ? [{ OR: [{ courtSlot: "current" }, { status: "in_progress" }] }] : []),
      ],
    },
    include: { player1: true, player2: true },
  });
  if (conflict) {
    throw new Error(
      `Cannot place this match: a team is already on court ${conflict.courtId} (${conflict.player1?.name} vs ${conflict.player2?.name}).`
    );
  }

  const displaced = displacedCheck;
  const displacedWasPlayed =
    !!displaced && displaced.id !== source.id && (await isUnderway(prisma, displaced));
  if (displaced && displacedWasPlayed && !opts.resetScore) {
    const live = await prisma.match.findUnique({
      where: { id: displaced.id },
      include: { player1: true, player2: true },
    });
    throw new Error(
      `Court ${courtId} is mid-match (${live?.player1?.name ?? "TBD"} vs ${live?.player2?.name ?? "TBD"}) — finish or retire it before putting another match on.`
    );
  }

  const changed: string[] = [];

  // Queued for these teams on some other slot: back to the open queue, so
  // nobody is called to a second court while they are playing on this one.
  if (slot === "current") {
    const queued = await prisma.match.findMany({
      where: {
        status: { not: "completed" },
        courtSlot: "next",
        id: { notIn: movingIds },
        OR: sharesATeam,
      },
    });
    for (const q of queued) {
      await prisma.match.update({
        where: { id: q.id },
        data: { courtId: null, courtSlot: null, status: q.status === "scheduled" ? "ready" : q.status },
      });
      changed.push(q.id);
    }
  }

  if (displaced && displaced.id !== source.id) {
    if (displacedWasPlayed) {
      // Asked for explicitly (see `resetScore`). The match goes back as if it
      // had never been started, so whenever it is really played it starts at
      // 0–0 and its clock starts then too.
      await prisma.pointEvent.deleteMany({ where: { matchId: displaced.id } });
    }
    const settled = displacedWasPlayed ? "scheduled" : displaced.status;
    await prisma.match.update({
      where: { id: displaced.id },
      data: {
        courtId: source.courtId,
        courtSlot: source.courtSlot,
        status: source.courtId ? settled : settled === "scheduled" ? "ready" : settled,
        ...(displacedWasPlayed ? { startedAt: null } : {}),
      },
    });
    changed.push(displaced.id);
  }

  await prisma.match.update({
    where: { id: source.id },
    data: {
      courtId,
      courtSlot: slot,
      status: source.status === "ready" ? "scheduled" : source.status,
    },
  });
  changed.push(source.id);

  await stampCalled(prisma);
  return changed;
}
