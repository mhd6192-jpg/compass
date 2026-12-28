import { NextResponse } from "next/server";
import { alhayatConfigured, socialEntrants } from "@/lib/alhayat";
import { checkPin } from "@/lib/rateLimit";

export const dynamic = "force-dynamic";

/**
 * Who registered for one social in the club admin system.
 *
 * Behind the organiser PIN for the same reason as the list beside it, and more
 * so: this is the names themselves. The id is a free string handed to the
 * admin system, so without a gate this route would be a way to read the
 * registration list of any social the club has ever held, from anywhere.
 *
 * Past the PIN it never fails — an empty list leaves the organiser exactly
 * where they were, typing names in.
 *
 * Guests come back alongside members, with `memberId: null`. The caller keeps
 * those ids so that, when the night's results are sent back, the standings can
 * name the real people rather than just strings.
 */
export async function POST(req: Request, { params }: { params: { id: string } }) {
  try {
    const body = await req.json().catch(() => ({}));
    const auth = await checkPin(req, "organiser", body.pin);
    if (!auth.ok) return NextResponse.json({ error: auth.error }, { status: auth.status });

    if (!alhayatConfigured()) {
      return NextResponse.json({ configured: false, event: null, entrants: [] });
    }

    const { event, entrants } = await socialEntrants(params.id);
    return NextResponse.json({ configured: true, event, entrants });
  } catch {
    return NextResponse.json({ configured: true, event: null, entrants: [] });
  }
}
