import { NextResponse } from "next/server";
import { alhayatConfigured, socialsOn } from "@/lib/alhayat";
import { checkPin } from "@/lib/rateLimit";

export const dynamic = "force-dynamic";

/**
 * Whether this deployment is linked to the club admin system at all.
 *
 * A boolean about how the server is configured, and nothing else — the setup
 * page needs it to decide whether to offer the panel, and a club that does not
 * use the link should never be told about a feature it does not have.
 *
 * Open, because that is all it is. The socials themselves are a POST below.
 */
export async function GET() {
  return NextResponse.json({ configured: alhayatConfigured() });
}

/**
 * The socials registered in the club admin system for a given day.
 *
 * Proxied rather than called from the setup page directly, because reaching
 * that system needs a shared secret and a secret in a browser is not a secret.
 *
 * Behind the ORGANISER PIN, and a POST for that reason rather than because it
 * changes anything. The rest of this app leaves reads open on a stated test —
 * a roster "leaks nothing the court screens do not" — and this fails that
 * test: it is the club's membership answering who signed up for what, people
 * who never turn up to a draw included, with a coach's rating beside each
 * name. The deployment URL is on a television in the clubhouse. Picking the
 * social for tonight is setting up an event, and setting up an event is what
 * the organiser PIN is for.
 *
 * `day` is `YYYY-MM-DD` for a day other than today — the organiser setting up
 * tomorrow's draw the night before. Parsed as local midnight, not UTC: a 7pm
 * social in Muscat is already the next day in UTC, and a UTC-based window
 * would file tonight's event under tomorrow.
 *
 * Past the PIN it never fails. An unreachable admin system and a day with
 * nothing on both answer with an empty list, which is the only distinction
 * the setup screen can act on anyway.
 */
export async function POST(req: Request) {
  try {
    const body = await req.json().catch(() => ({}));
    const auth = await checkPin(req, "organiser", body.pin);
    if (!auth.ok) return NextResponse.json({ error: auth.error }, { status: auth.status });

    if (!alhayatConfigured()) return NextResponse.json({ configured: false, events: [] });

    let day = new Date();
    if (typeof body.day === "string") {
      const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(body.day);
      // Built from parts, so it lands on local midnight; `new Date("2026-10-31")`
      // is parsed as UTC and would shift the window by the timezone offset.
      if (m) day = new Date(Number(m[1]), Number(m[2]) - 1, Number(m[3]));
    }

    return NextResponse.json({ configured: true, events: await socialsOn(day) });
  } catch {
    return NextResponse.json({ configured: true, events: [] });
  }
}
