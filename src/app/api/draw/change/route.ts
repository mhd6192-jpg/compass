import { NextResponse } from "next/server";
import { prisma } from "@/lib/db";
import { broadcastSnapshot } from "@/lib/broadcast";
import { changeDraw } from "@/lib/bracket/drawChange";
import { isTournamentFormat } from "@/lib/bracket/formats";
import { MAX_AMERICANO_ROUNDS } from "@/lib/bracket/americano";
import { readScoring } from "@/lib/bracket/scoringInput";
import { checkPin } from "@/lib/rateLimit";
import { getIO, EVENTS } from "@/lib/socket";

export const dynamic = "force-dynamic";
/** Archiving and redrawing over a database that may be waking up. */
export const maxDuration = 60;

/**
 * Turns the running event into a different kind of draw.
 *
 * The organiser PIN: it replaces every fixture on every court, which is the
 * organiser's decision and not something to reach by accident from a court.
 */
export async function POST(req: Request) {
  try {
    const body = await req.json().catch(() => ({}));
    const auth = await checkPin(req, "organiser", body.pin);
    if (!auth.ok) return NextResponse.json({ error: auth.error }, { status: auth.status });

    if (!isTournamentFormat(body.format)) {
      return NextResponse.json({ error: "Pick the type of draw to change to." }, { status: 400 });
    }
    if (!Array.isArray(body.names) || !body.names.every((n: unknown) => typeof n === "string")) {
      return NextResponse.json({ error: "Entrant names are required" }, { status: 400 });
    }
    const amRounds = Number(body.amRounds) || 0;
    if (amRounds !== 0 && (!Number.isInteger(amRounds) || amRounds < 1 || amRounds > MAX_AMERICANO_ROUNDS)) {
      return NextResponse.json({ error: `Rounds must be between 1 and ${MAX_AMERICANO_ROUNDS}` }, { status: 400 });
    }
    const rules = body.scoring ? readScoring(body.scoring) : null;
    if (rules && !rules.ok) return NextResponse.json({ error: rules.error }, { status: 400 });
    const courtIds: number[] | undefined = Array.isArray(body.courtIds)
      ? [...new Set<number>(body.courtIds.map(Number).filter((n: number) => Number.isInteger(n) && n >= 1 && n <= 12))]
      : undefined;
    if (courtIds && courtIds.length === 0) {
      return NextResponse.json({ error: "Pick at least one court (numbers 1-12)" }, { status: 400 });
    }

    const result = await changeDraw(prisma, {
      format: body.format,
      names: body.names,
      discipline: body.discipline === "singles" ? "singles" : body.discipline === "doubles" ? "doubles" : undefined,
      amRounds,
      thirdPlace: body.format === "two-group" && body.thirdPlace === true,
      courtIds,
      scoring: rules?.scoring,
    });

    try {
      await broadcastSnapshot();
      getIO()?.emit(EVENTS.TOURNAMENT_STARTED, {});
    } catch (e) {
      console.error("The draw was changed, but the screens could not be told:", e);
    }
    return NextResponse.json({ ok: true, ...result });
  } catch (e) {
    return NextResponse.json({ error: e instanceof Error ? e.message : "Could not change the draw" }, { status: 400 });
  }
}
