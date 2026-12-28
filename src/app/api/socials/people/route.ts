import { NextResponse } from "next/server";
import { alhayatConfigured } from "@/lib/alhayat";
import { prisma } from "@/lib/db";
import { checkPin } from "@/lib/rateLimit";
import { readDirectory } from "@/lib/socialPeople";

export const dynamic = "force-dynamic";

/**
 * Everybody who has come to a social, and the socials they came to.
 *
 * Behind the organiser PIN and a POST, for the reason given in ../route.ts: it
 * is the club's membership answering who goes to what.
 */
export async function POST(req: Request) {
  try {
    const body = await req.json().catch(() => ({}));
    const auth = await checkPin(req, "organiser", body.pin);
    if (!auth.ok) return NextResponse.json({ error: auth.error }, { status: auth.status });
    return NextResponse.json({ configured: alhayatConfigured(), ...(await readDirectory(prisma)) });
  } catch (e) {
    console.error("The people list could not be read:", e);
    return NextResponse.json({ error: "The people list could not be read just now. Try again in a moment." }, { status: 500 });
  }
}
