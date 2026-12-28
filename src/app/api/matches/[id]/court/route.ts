import { NextResponse } from "next/server";
import { prisma } from "@/lib/db";
import { getCourtIds } from "@/lib/bracket/courts";
import { changeCourtMatch } from "@/lib/bracket/courtChange";
import { checkPin } from "@/lib/rateLimit";
import { broadcastSnapshot } from "@/lib/broadcast";

export async function POST(req: Request, { params }: { params: { id: string } }) {
  try {
    const body = await req.json();
    const auth = await checkPin(req, "coach", body.pin);
    if (!auth.ok) return NextResponse.json({ error: auth.error }, { status: auth.status });
    const courtId = Number(body.courtId);
    const slot = body.slot === "current" || body.slot === "next" ? body.slot : null;
    // Only ever a literal true: wiping a score is never inferred from a truthy
    // string or a stray field.
    const resetScore = body.resetScore === true;
    const courtIds = await getCourtIds(prisma);
    if (!courtIds.includes(courtId) || !slot) {
      return NextResponse.json({ error: `courtId (${courtIds.join("|")}) and slot ('current'|'next') are required` }, { status: 400 });
    }
    await changeCourtMatch(prisma, params.id, courtId, slot, { resetScore });
    await broadcastSnapshot();
    return NextResponse.json({ ok: true });
  } catch (e) {
    const message = e instanceof Error ? e.message : "Failed to reassign court";
    return NextResponse.json({ error: message }, { status: 400 });
  }
}
