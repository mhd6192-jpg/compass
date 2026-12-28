import { NextResponse } from "next/server";
import { alhayatConfigured, SOCIAL_WINDOW_MS } from "@/lib/alhayat";
import { prisma } from "@/lib/db";
import { checkPin } from "@/lib/rateLimit";
import { syncSocials } from "@/lib/socialPeople";
import { isMissingTable } from "@/lib/v2/reset";

export const dynamic = "force-dynamic";
export const maxDuration = 60;

/**
 * Reads another month of socials from the club's admin system.
 *
 * Starts a month ahead, so tonight and what is coming up arrive first, and goes
 * back from there: each answer says where to carry on from.
 */
export async function POST(req: Request) {
  try {
    const body = await req.json().catch(() => ({}));
    const auth = await checkPin(req, "organiser", body.pin);
    if (!auth.ok) return NextResponse.json({ error: auth.error }, { status: auth.status });
    if (!alhayatConfigured()) return NextResponse.json({ configured: false, reached: false, socials: 0, next: null });

    const asked = typeof body.before === "string" ? new Date(body.before) : null;
    const before = asked && !Number.isNaN(asked.getTime()) ? asked : new Date(Date.now() + SOCIAL_WINDOW_MS);
    return NextResponse.json({ configured: true, ready: true, ...(await syncSocials(prisma, before)) });
  } catch (e) {
    if (isMissingTable(e)) return NextResponse.json({ configured: true, ready: false, reached: false, socials: 0, next: null });
    console.error("The socials could not be read:", e);
    return NextResponse.json({ error: "The socials could not be read just now. Try again in a moment." }, { status: 500 });
  }
}
