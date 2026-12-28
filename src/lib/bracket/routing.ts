import type { Prisma, PrismaClient } from "@prisma/client";
import { applyPoint, computeMatchState, ScoringConfig } from "../scoring/engine";
import { ScoreInput, synthPoints } from "../scoring/synth";
import { rebalanceCourts } from "./courts";
import { ensureDecider, isDeciderRow, removeUnplayedDecider } from "./decider";
import { ensureSemifinals, isGroupRow, retractSemifinals } from "./qualify";
import { settleCourts } from "./lineup";
import { closeLaterRotatingRounds, isRotatingRow, openNextRotatingRound } from "./rotatingRounds";
import { AnimationTier, isDerivedRounds } from "../types";

type Tx = Prisma.TransactionClient;

export { getScoringConfig } from "./config";
import { getScoringConfig } from "./config";

async function loadPointSlots(client: Tx, matchId: string): Promise<Array<1 | 2>> {
  const points = await client.pointEvent.findMany({ where: { matchId }, orderBy: { seq: "asc" } });
  return points.map((p) => p.slot as 1 | 2);
}

async function applyPlayerToMatch(tx: Tx, targetId: string, slot: 1 | 2, playerId: string) {
  const field = slot === 1 ? "player1Id" : "player2Id";
  const target = await tx.match.update({ where: { id: targetId }, data: { [field]: playerId } });
  if (target.player1Id && target.player2Id && target.status === "pending") {
    await tx.match.update({ where: { id: targetId }, data: { status: "ready", readyAt: new Date() } });
  }
}

/** Reverses a single player-slot assignment made by propagation, used by undo. Only safe if the target match hasn't started. */
async function retractPlayerFromMatch(tx: Tx, targetId: string, slot: 1 | 2, sent: string | null) {
  const field = slot === 1 ? "player1Id" : "player2Id";
  const target = await tx.match.findUniqueOrThrow({ where: { id: targetId } });
  const pointCount = await tx.pointEvent.count({ where: { matchId: targetId } });
  if (target.status === "completed" || pointCount > 0) {
    throw new Error("Cannot undo: the next match this player advanced to has already started.");
  }
  // The draw can be rearranged by hand, so the place this result filled may hold
  // somebody else by now. Emptying it would knock out a player who has nothing
  // to do with the match being undone.
  if (sent && target[field] !== sent) {
    throw new Error(
      "Cannot undo: the next round has been rearranged since this result. Put its players back where they were first."
    );
  }
  await tx.match.update({
    where: { id: targetId },
    data: {
      [field]: null,
      status: "pending",
      readyAt: null,
      courtId: null,
      courtSlot: null,
    },
  });
}

async function propagateResult(tx: Tx, matchId: string): Promise<string[]> {
  const match = await tx.match.findUniqueOrThrow({ where: { id: matchId } });
  const affected: string[] = [];

  if (match.feedWinnerMatchId && match.winnerId && match.feedWinnerSlot) {
    await applyPlayerToMatch(tx, match.feedWinnerMatchId, match.feedWinnerSlot as 1 | 2, match.winnerId);
    affected.push(match.feedWinnerMatchId);
  }
  if (match.feedLoserMatchId && match.loserId && match.feedLoserSlot) {
    await applyPlayerToMatch(tx, match.feedLoserMatchId, match.feedLoserSlot as 1 | 2, match.loserId);
    affected.push(match.feedLoserMatchId);
  }
  return affected;
}

interface CompleteOpts {
  forced?: boolean;
  reason?: string;
}

async function completeMatch(tx: Tx, matchId: string, winnerSlot: 1 | 2, opts: CompleteOpts = {}) {
  const match = await tx.match.findUniqueOrThrow({ where: { id: matchId } });
  if (match.status === "completed") throw new Error("Match already completed");
  if (!match.player1Id || !match.player2Id) throw new Error("Match is missing a player");

  const winnerId = winnerSlot === 1 ? match.player1Id : match.player2Id;
  const loserId = winnerSlot === 1 ? match.player2Id : match.player1Id;

  await tx.match.update({
    where: { id: matchId },
    data: {
      status: "completed",
      winnerId,
      loserId,
      completedAt: new Date(),
      courtSlot: null,
      forcedEnd: opts.forced ?? false,
      forcedEndReason: opts.reason ?? null,
    },
  });

  const routedIds = await propagateResult(tx, matchId);
  // Must run before the rebalance: if the group just ended level, the play-off
  // it creates needs to be in the pool when courts are handed out.
  const config = await getScoringConfig(tx);
  const deciderId = await ensureDecider(tx, config);
  const semiIds = await ensureSemifinals(tx, config);
  // Finishing the last match of a rotating-partner round is what lets the next
  // one out — also before the rebalance, so those matches are in the pool when
  // the courts are handed out and the round turns over without a gap.
  const openedIds = await openNextRotatingRound(tx);
  const courtChangedIds = await rebalanceCourts(tx);
  // A group format has no championship match — except the play-off or the final,
  // when there is one.
  const championshipWon =
    (match.bracket === "E" && match.isBracketFinal) || isDeciderRow(match) || (match.bracket === "F" && match.isBracketFinal);

  return {
    championshipWon,
    affected: [...routedIds, ...(deciderId ? [deciderId] : []), ...semiIds, ...openedIds, ...courtChangedIds],
  };
}

export interface ScorePointResult {
  tier: AnimationTier;
  matchId: string;
  completed: boolean;
  championshipWon: boolean;
  affectedMatchIds: string[];
  /** The point was already recorded; this call changed nothing. */
  duplicate?: boolean;
}

/**
 * Records one point.
 *
 * `expectedSeq` makes the call safe to retry, which is what lets a coach keep
 * scoring on a dropped connection. The dangerous case is a request the server
 * processed and answered into a dead socket: without a sequence number the
 * phone cannot tell "never arrived" from "arrived, reply lost", and retrying
 * would silently score the point twice. With one, a replay of an already-
 * recorded point is recognised and ignored.
 *
 * Omit it and the old behaviour applies — the point is simply appended.
 */
/**
 * A refusal the server means, as distinct from a fault it suffered.
 *
 * The point route used to answer 400 for both, and the offline queue read every
 * non-401, non-429 reply as "the server has considered this and said no" and
 * deleted that match's whole backlog. A database blip, a transaction timeout or
 * a platform 502 therefore threw away points a coach had already tapped — the
 * exact failure the queue exists to prevent, reached through the door next to
 * the one `checkOutbox429.ts` was written to close.
 *
 * Only these refusals are decisions: the match is gone, it is already over, or
 * the device is out of step and replaying would write a wrong score. Everything
 * else is worth retrying.
 */
export class ScoringRefusal extends Error {
  readonly refusal = true as const;
}

export async function scorePoint(
  client: PrismaClient,
  matchId: string,
  slot: 1 | 2,
  expectedSeq?: number,
  tappedAt?: Date
): Promise<ScorePointResult> {
  return client.$transaction(async (tx) => {
    // Looked up rather than asserted, so a match that no longer exists is a
    // refusal and not a fault. A draw that has been reset while a phone still
    // holds points for it would otherwise be retried for ever.
    const match = await tx.match.findUnique({ where: { id: matchId } });
    if (!match) throw new ScoringRefusal("That match is no longer in the draw");
    if (match.status === "completed") throw new ScoringRefusal("Match already completed");
    if (!match.player1Id || !match.player2Id) throw new ScoringRefusal("Match is missing a player");

    const config = await getScoringConfig(tx);
    const existingSlots = await loadPointSlots(tx, matchId);
    const seq = existingSlots.length + 1;

    if (expectedSeq !== undefined) {
      if (expectedSeq < seq) {
        // Already recorded — this is a replay of a point whose reply was lost.
        const state = computeMatchState(existingSlots, config);
        return {
          tier: "point" as AnimationTier,
          matchId,
          completed: !!state.matchWinnerSlot,
          championshipWon: false,
          affectedMatchIds: [matchId],
          duplicate: true,
        };
      }
      if (expectedSeq > seq) {
        // The phone thinks more points exist than the server has: an earlier one
        // never landed. Applying this would record the wrong score, so refuse
        // and let the client resync.
        throw new ScoringRefusal(`Out of step: this device recorded ${expectedSeq - 1} points, the match has ${seq - 1}.`);
      }
    }

    const before = computeMatchState(existingSlots, config);
    const { state: after, tier } = applyPoint(before, slot, config);

    await tx.pointEvent.create({ data: { matchId, seq, slot, tappedAt: tappedAt ?? null } });

    if (match.status === "scheduled") {
      await tx.match.update({ where: { id: matchId }, data: { status: "in_progress", startedAt: new Date() } });
    }

    let completed = false;
    let championshipWon = false;
    let affected: string[] = [matchId];

    if (after.matchWinnerSlot) {
      completed = true;
      const result = await completeMatch(tx, matchId, after.matchWinnerSlot);
      championshipWon = result.championshipWon;
      affected = affected.concat(result.affected);
    }

    const finalTier: AnimationTier = championshipWon ? "champion" : tier;
    return {
      tier: finalTier,
      matchId,
      completed,
      championshipWon,
      affectedMatchIds: Array.from(new Set(affected)),
    };
  });
}

/**
 * Removes the most recent point.
 *
 * `expectedLastSeq` is what makes this safe to retry, and it matters more here
 * than anywhere else: undo is the one action that destroys a real record, so a
 * request whose reply was lost and then repeated would quietly delete a second
 * point that nobody meant to touch. Passing the seq the caller believes is last
 * turns a replay into a no-op.
 */
/**
 * Takes back everything completing a match set in motion, so the row can be
 * reopened or completed differently.
 *
 * Pulled out of `undoLastPoint` because a forced end recorded for the WRONG side
 * had no way back at all. Re-running `forceEndMatch` fell through to
 * `completeMatch`, which refuses a completed match; `applyManualScore` refuses
 * one too; and undo opens with "No points to undo" — which is exactly the
 * walkover case, where there are no points. So a no-show awarded to the wrong
 * entrant was permanent, and it had already sent that entrant into the next
 * round.
 *
 * Returns what else it touched, and the court slot the match may reclaim.
 */
async function retractCompletion(tx: Tx, match: Prisma.MatchGetPayload<object>): Promise<{ affected: string[]; restoreCourtSlot: "current" | null }> {
  const affected: string[] = [];
      // A group result that triggered the title play-off has to take it back down
      // with it — otherwise the table gets ranked against a match that shouldn't exist.
      if (!isDeciderRow(match)) {
        affected.push(...(await removeUnplayedDecider(tx)));
      }
      // Same for the two-group format: undoing a group result un-qualifies the
      // teams it sent to the semifinals.
      if (isGroupRow(match)) {
        affected.push(...(await retractSemifinals(tx)));
      }
      // ...and reopening a rotating-partner match puts its round back in
      // progress, so any round this result released has to be taken back.
      if (isRotatingRow(match)) {
        affected.push(...(await closeLaterRotatingRounds(tx, match.round)));
      }
      // Must retract propagation before we can safely reopen the match.
      if (match.feedWinnerMatchId && match.feedWinnerSlot) {
        await retractPlayerFromMatch(tx, match.feedWinnerMatchId, match.feedWinnerSlot as 1 | 2, match.winnerId);
        affected.push(match.feedWinnerMatchId);
      }
      if (match.feedLoserMatchId && match.feedLoserSlot) {
        await retractPlayerFromMatch(tx, match.feedLoserMatchId, match.feedLoserSlot as 1 | 2, match.loserId);
        affected.push(match.feedLoserMatchId);
      }
      // Restoring this match's court slot could collide with a match already
      // promoted into it since completion. Only safe if that occupant hasn't started.
      let restoreCourtSlot: "current" | null = null;
      if (match.courtId) {
        const occupying = await tx.match.findFirst({ where: { courtId: match.courtId, courtSlot: "current" } });
        if (occupying && occupying.id !== match.id) {
          const occupyingPoints = await tx.pointEvent.count({ where: { matchId: occupying.id } });
          if (occupying.status === "completed" || occupyingPoints > 0) {
            throw new Error("Cannot undo: another match has already started on this match's court.");
          }
          await tx.match.update({
            where: { id: occupying.id },
            data: { courtId: null, courtSlot: null, status: "ready" },
          });
          affected.push(occupying.id);
        }
        restoreCourtSlot = "current";
      }
  return { affected, restoreCourtSlot };
}

/**
 * Refuses to reopen a match whose players have moved on to another one.
 *
 * Reopening puts it back on its court, and nobody can be on two. A match that is
 * only waiting for them steps aside (see `settleCourts`); one with points on it
 * is really being played, so the answer is to finish that first.
 *
 * Asked last. If a later round has begun, finishing the other match would not
 * help, and that is what the person needs to be told.
 */
async function guardStillFree(tx: Tx, match: Prisma.MatchGetPayload<object>): Promise<void> {
  const people = [match.player1Id, match.player2Id, match.player1PartnerId, match.player2PartnerId].filter((x): x is string => !!x);
  const busy = await tx.match.findFirst({
    where: {
      id: { not: match.id },
      status: { not: "completed" },
      courtSlot: "current",
      points: { some: {} },
      OR: [
        { player1Id: { in: people } },
        { player2Id: { in: people } },
        { player1PartnerId: { in: people } },
        { player2PartnerId: { in: people } },
      ],
    },
    include: { player1: true, player2: true, player1Partner: true, player2Partner: true },
  });
  if (!busy) return;
  const who = [busy.player1, busy.player2, busy.player1Partner, busy.player2Partner].find((p) => p && people.includes(p.id));
  throw new Error(
    `Cannot undo: ${who?.name ?? "one of the players"} is already playing on court ${busy.courtId}. If only the score is wrong, correct it in the results instead.`
  );
}

export async function undoLastPoint(
  client: PrismaClient,
  matchId: string,
  expectedLastSeq?: number,
  /** Only take a result back. Asked twice, the second time finds nothing to do. */
  reopen = false
): Promise<{ affectedMatchIds: string[]; removed: boolean }> {
  return client.$transaction(async (tx) => {
    const match = await tx.match.findUniqueOrThrow({ where: { id: matchId } });
    if (reopen && match.status !== "completed") return { affectedMatchIds: [matchId], removed: true };
    const last = await tx.pointEvent.findFirst({ where: { matchId }, orderBy: { seq: "desc" } });

    // A retirement ended the match, not a point. Taking it back gives the match
    // back exactly as it stood — and a walkover pressed on the wrong side, which
    // has no points at all, used to have no way back whatever.
    if (match.status === "completed" && match.forcedEnd) {
      const retracted = await retractCompletion(tx, match);
      await guardStillFree(tx, match);
      await tx.match.update({
        where: { id: matchId },
        data: {
          status: last ? "in_progress" : match.courtId ? "scheduled" : "ready",
          startedAt: last ? match.startedAt : null,
          winnerId: null,
          loserId: null,
          completedAt: null,
          forcedEnd: false,
          forcedEndReason: null,
          courtSlot: retracted.restoreCourtSlot,
        },
      });
      const bumped = await settleCourts(tx, [matchId]);
      const moved = await rebalanceCourts(tx);
      return { affectedMatchIds: Array.from(new Set([matchId, ...retracted.affected, ...bumped, ...moved])), removed: true };
    }
    if (!last) throw new Error("No points to undo");

    if (expectedLastSeq !== undefined && last.seq !== expectedLastSeq) {
      // The last point is not the one the caller was looking at, so their undo
      // has already been applied. Doing it again would eat a different point.
      return { affectedMatchIds: [matchId], removed: false };
    }

    let affected: string[] = [matchId];

    if (match.status === "completed") {
      const retracted = await retractCompletion(tx, match);
      await guardStillFree(tx, match);
      affected = affected.concat(retracted.affected);
      const restoreCourtSlot = retracted.restoreCourtSlot;

      await tx.pointEvent.delete({ where: { id: last.id } });

      const remaining = await loadPointSlots(tx, matchId);
      const config = await getScoringConfig(tx);
      const state = computeMatchState(remaining, config);

      await tx.match.update({
        where: { id: matchId },
        data: {
          status: state.totalPoints > 0 ? "in_progress" : "scheduled",
          winnerId: null,
          loserId: null,
          completedAt: null,
          forcedEnd: false,
          forcedEndReason: null,
          courtSlot: restoreCourtSlot,
        },
      });
      affected = affected.concat(await settleCourts(tx, [matchId]));
    } else {
      await tx.pointEvent.delete({ where: { id: last.id } });
    }

    const courtChanged = await rebalanceCourts(tx);
    affected = affected.concat(courtChanged);
    return { affectedMatchIds: Array.from(new Set(affected)), removed: true };
  });
}

/**
 * Ends a match early — a retirement, an injury, a no-show.
 *
 * Safe to repeat. Completing a match propagates its winner into the next round
 * and can trigger a decider or the semifinals, so re-running it on a match that
 * is already forced-ended would push those consequences through a second time.
 * A replay of the same decision is therefore recognised and does nothing.
 */
export async function forceEndMatch(
  client: PrismaClient,
  matchId: string,
  winnerSlot: 1 | 2,
  reason: string
): Promise<{ championshipWon: boolean; affectedMatchIds: string[]; alreadyEnded: boolean }> {
  return client.$transaction(async (tx) => {
    const existing = await tx.match.findUniqueOrThrow({ where: { id: matchId } });
    const intendedWinner = winnerSlot === 1 ? existing.player1Id : existing.player2Id;

    if (existing.status === "completed" && existing.forcedEnd && existing.winnerId === intendedWinner) {
      return { championshipWon: false, affectedMatchIds: [matchId], alreadyEnded: true };
    }

    // A forced end recorded for the WRONG side. This used to fall through to
    // `completeMatch`, which refuses a completed match, and there was no way
    // back: `applyManualScore` refuses one too, and undo opens with "No points
    // to undo" — which is exactly the walkover case, where there are none. So a
    // no-show awarded to the wrong entrant was permanent, and it had already
    // sent that entrant into the next round. Correcting it is taking the first
    // decision back and making the other one.
    let corrected: string[] = [];
    if (existing.status === "completed" && existing.forcedEnd) {
      const retracted = await retractCompletion(tx, existing);
      corrected = retracted.affected;
      const points = await loadPointSlots(tx, matchId);
      await tx.match.update({
        where: { id: matchId },
        data: {
          status: points.length > 0 ? "in_progress" : "scheduled",
          winnerId: null,
          loserId: null,
          completedAt: null,
          forcedEnd: false,
          forcedEndReason: null,
          courtSlot: retracted.restoreCourtSlot,
        },
      });
    }

    const result = await completeMatch(tx, matchId, winnerSlot, { forced: true, reason });
    return {
      championshipWon: result.championshipWon,
      affectedMatchIds: Array.from(new Set([matchId, ...corrected, ...result.affected])),
      alreadyEnded: false,
    };
  });
}

export interface ManualScoreResult {
  completed: boolean;
  championshipWon: boolean;
  affectedMatchIds: string[];
}

/**
 * Replaces a match's score with a manually-entered one. `finalize` = true means
 * the entered score must complete the match (used for "end now with this score");
 * false leaves it in progress (used for "edit / correct the current score").
 *
 * Regenerates synthetic point events so everything downstream (display driver,
 * undo, DTO) stays consistent with the point-sourced model. A finished match is
 * left alone unless `correct` says that changing it is the point.
 */
/**
 * Puts a different score on a match that is already finished.
 *
 * This used to be an undo followed by a new score, which meant the match went
 * back on court in between: refused once the next match there had started, and
 * refused in an americano as soon as round two had, so a mistyped score noticed
 * a minute late was there for good. Nobody has to play anything again, so
 * nothing on any court needs to move.
 *
 * What does have to move is whatever was worked out from the old result and has
 * not been played yet: who goes through, a play-off, the next ladder. If that is
 * already under way the correction still goes in, except where it would change
 * who won and the people now playing are only there because of it.
 */
async function correctResult(
  tx: Tx,
  match: Prisma.MatchGetPayload<object>,
  slots: Array<1 | 2>,
  winnerSlot: 1 | 2,
  config: ScoringConfig
): Promise<string[]> {
  const winnerId = winnerSlot === 1 ? match.player1Id : match.player2Id;
  const loserId = winnerSlot === 1 ? match.player2Id : match.player1Id;
  const turned = winnerId !== match.winnerId;
  if (!turned && !match.forcedEnd && (await loadPointSlots(tx, match.id)).join() === slots.join()) return []; // asked twice

  const affected: string[] = [];
  if (turned) {
    if (match.feedWinnerMatchId && match.feedWinnerSlot) {
      await retractPlayerFromMatch(tx, match.feedWinnerMatchId, match.feedWinnerSlot as 1 | 2, match.winnerId);
    }
    if (match.feedLoserMatchId && match.feedLoserSlot) {
      await retractPlayerFromMatch(tx, match.feedLoserMatchId, match.feedLoserSlot as 1 | 2, match.loserId);
    }
  }
  if (isGroupRow(match)) affected.push(...(await retractSemifinals(tx)));
  if (match.bracket === "RR" && !isDeciderRow(match)) affected.push(...(await removeUnplayedDecider(tx)));

  const cfg = await tx.tournamentConfig.findUnique({ where: { id: "default" } });
  if (isRotatingRow(match) && isDerivedRounds(cfg?.format)) {
    // A ladder and a queue follow who won. The mexicanos follow the points.
    const byWinner = cfg?.format === "king-court" || cfg?.format === "winner-court";
    const begun = await tx.match.count({
      where: { bracket: "AM", round: { gt: match.round }, status: { in: ["completed", "in_progress"] } },
    });
    if (begun > 0 && byWinner && turned) {
      throw new Error("Cannot change who won: the next round was drawn from that result and has already started.");
    }
    if (begun === 0 && (turned || !byWinner)) affected.push(...(await closeLaterRotatingRounds(tx, match.round)));
  }

  await tx.pointEvent.deleteMany({ where: { matchId: match.id } });
  await tx.pointEvent.createMany({ data: slots.map((slot, i) => ({ matchId: match.id, seq: i + 1, slot })) });
  await tx.match.update({ where: { id: match.id }, data: { winnerId, loserId, forcedEnd: false, forcedEndReason: null } });

  if (turned) affected.push(...(await propagateResult(tx, match.id)));
  const deciderId = await ensureDecider(tx, config);
  affected.push(...(deciderId ? [deciderId] : []), ...(await ensureSemifinals(tx, config)), ...(await openNextRotatingRound(tx)));
  affected.push(...(await rebalanceCourts(tx)));
  return affected;
}

export async function applyManualScore(
  client: PrismaClient,
  matchId: string,
  input: ScoreInput,
  finalize: boolean,
  /** The match is finished and its score was wrong. */
  correct = false
): Promise<ManualScoreResult> {
  return client.$transaction(async (tx) => {
    const match = await tx.match.findUniqueOrThrow({ where: { id: matchId } });
    if (match.status === "completed" && !(correct && finalize)) {
      throw new Error("Match is already completed — undo it first to change the score");
    }
    if (!match.player1Id || !match.player2Id) throw new Error("Match is missing a player");

    const config = await getScoringConfig(tx);
    const { slots, matchWinnerSlot } = synthPoints(input, config);

    if (finalize && matchWinnerSlot === null) {
      throw new Error("That score doesn't finish the match — add the deciding set, or use Save instead of Finish");
    }
    if (!finalize && matchWinnerSlot !== null) {
      throw new Error("That score finishes the match — use Finish match instead of Save");
    }

    if (match.status === "completed" && matchWinnerSlot) {
      const moved = await correctResult(tx, match, slots, matchWinnerSlot, config);
      return { completed: true, championshipWon: false, affectedMatchIds: Array.from(new Set([matchId, ...moved])) };
    }

    // Swap in the synthetic point events.
    await tx.pointEvent.deleteMany({ where: { matchId } });
    for (let k = 0; k < slots.length; k++) {
      await tx.pointEvent.create({ data: { matchId, seq: k + 1, slot: slots[k] } });
    }

    if (finalize && matchWinnerSlot) {
      if (!match.startedAt) {
        await tx.match.update({ where: { id: matchId }, data: { startedAt: new Date() } });
      }
      const result = await completeMatch(tx, matchId, matchWinnerSlot);
      return {
        completed: true,
        championshipWon: result.championshipWon,
        affectedMatchIds: Array.from(new Set([matchId, ...result.affected])),
      };
    }

    // Partial: keep it in progress on its court.
    await tx.match.update({
      where: { id: matchId },
      data: {
        status: slots.length > 0 ? "in_progress" : match.courtId ? "scheduled" : match.status,
        startedAt: slots.length > 0 && !match.startedAt ? new Date() : match.startedAt,
      },
    });
    const courtChanged = await rebalanceCourts(tx);
    return { completed: false, championshipWon: false, affectedMatchIds: Array.from(new Set([matchId, ...courtChanged])) };
  });
}
