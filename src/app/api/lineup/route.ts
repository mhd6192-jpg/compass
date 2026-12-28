import { NextResponse } from "next/server";
import { prisma } from "@/lib/db";
import { broadcastSnapshot } from "@/lib/broadcast";
import { replacePlayer } from "@/lib/bracket/field";
import { changeLineup, LineupRefusal, placeEntrant, swapPlaces, type PlaceRef, type ScoreChoice } from "@/lib/bracket/lineup";
import { resolveMembers } from "@/lib/members";
import { checkPin } from "@/lib/rateLimit";

export const dynamic = "force-dynamic";

/** One end of a swap, checked rather than trusted. */
function placeRef(raw: unknown): PlaceRef | null {
  const r = raw as { matchId?: unknown; slot?: unknown; member?: unknown; holds?: unknown } | null;
  if (!r || typeof r.matchId !== "string" || (r.slot !== 1 && r.slot !== 2)) return null;
  return {
    matchId: r.matchId,
    slot: r.slot,
    member: r.member === 1 ? 1 : 0,
    holds: typeof r.holds === "string" ? r.holds : undefined,
  };
}

/**
 * Who is in which match, changed after the draw has started.
 *
 *   swap        two people trade places
 *   place       somebody already in the draw goes into one place
 *   substitute  a new name takes somebody's place for the rest of the event
 *
 * The coach PIN, because this happens at the side of a court with four people
 * waiting. Sending for the organiser is how a match ends up being played under
 * the wrong names.
 */
export async function POST(req: Request) {
  try {
    const body = await req.json().catch(() => ({}));
    const auth = await checkPin(req, "coach", body.pin);
    if (!auth.ok) return NextResponse.json({ error: auth.error }, { status: auth.status });

    const scores: ScoreChoice | undefined = body.scores === "keep" || body.scores === "reset" ? body.scores : undefined;
    let affected: string[];

    if (body.action === "swap") {
      const [a, b] = [placeRef(body.a), placeRef(body.b)];
      if (!a || !b) return NextResponse.json({ error: "Pick the two people who should trade places." }, { status: 400 });
      affected = await changeLineup(prisma, (tx) => swapPlaces(tx, a, b, scores));
    } else if (body.action === "place") {
      const at = placeRef(body.at);
      if (!at || typeof body.playerId !== "string") {
        return NextResponse.json({ error: "Pick who should go in, and where." }, { status: 400 });
      }
      affected = await changeLineup(prisma, (tx) => placeEntrant(tx, at, body.playerId, scores));
    } else if (body.action === "substitute") {
      const name = String(body.name ?? "").trim();
      // Outside the transaction, for the reason given in the field route: on a
      // database without the member tables this fails, and it must not take the
      // substitution down with it.
      const [memberId] = name ? await resolveMembers(prisma, [name]) : [null];
      affected = await changeLineup(prisma, async (tx) => {
        await replacePlayer(tx, String(body.playerId ?? ""), name, memberId, scores);
        return [];
      });
    } else {
      return NextResponse.json({ error: "Say what should change: swap, place or substitute." }, { status: 400 });
    }

    await broadcastSnapshot();
    return NextResponse.json({ ok: true, affected });
  } catch (e) {
    const code = e instanceof LineupRefusal ? e.code : undefined;
    return NextResponse.json({ error: e instanceof Error ? e.message : "Could not change the line-up", code }, { status: 400 });
  }
}
