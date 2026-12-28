import type { PrismaClient } from "@prisma/client";
import { manualAssignCourt, rebalanceCourts, type ManualAssignOptions } from "./courts";
import { followCourtMoves } from "../v2/server";

/**
 * "Change the match" end to end: the move, the queue refill it may need, and
 * the court TVs following it.
 *
 * Kept out of the route so the check that replays a real evening runs exactly
 * this, rather than a copy of it that could drift.
 *
 * The move and the rebalance share one transaction: the move checks that
 * nobody on this side is already out on another court and then writes, and
 * read-then-write outside a transaction is exactly how two organisers pressing
 * Change at the same moment both pass the check and both write. The rebalance
 * refills any queue slot the move emptied — a "next" match sent back because
 * one of its teams is now playing here — with a pairing that is actually free.
 *
 * The longer timeout is for a slow database on a busy night: the default five
 * seconds is not much once the rebalance's reads are added, and a timed-out
 * move is a coach pressing Change twice.
 */
export async function changeCourtMatch(
  prisma: PrismaClient,
  matchId: string,
  courtId: number,
  slot: "current" | "next",
  opts: ManualAssignOptions = {}
): Promise<string[]> {
  const moved = await prisma.$transaction(
    async (tx) => {
      const changed = await manualAssignCourt(tx, matchId, courtId, slot, opts);
      await rebalanceCourts(tx);
      return changed;
    },
    { maxWait: 10_000, timeout: 15_000 }
  );
  await followCourtMoves(prisma, moved);
  return moved;
}
