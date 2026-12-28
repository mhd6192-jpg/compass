import { NextResponse } from "next/server";
import { prisma } from "@/lib/db";
import { seedTournament } from "@/lib/bracket/seed";
import { arrangeDraw } from "@/lib/bracket/seedArrange";
import { broadcastSnapshot } from "@/lib/broadcast";
import { readScoring } from "@/lib/bracket/scoringInput";
import { isRotatingPartners, type TournamentFormat } from "@/lib/types";
import { isTournamentFormat, validateField } from "@/lib/bracket/formats";
import { MAX_AMERICANO_ROUNDS } from "@/lib/bracket/americano";
import { claimOrganiser, setOrganiserPin } from "@/lib/auth";
import { checkPin } from "@/lib/rateLimit";
import { getIO, EVENTS } from "@/lib/socket";

export async function POST(req: Request) {
  try {
    const body = await req.json();
    const { names, pin, seeds, arrange, format, discipline } = body;
    // The registry owns every format's field rule, so this route cannot drift
    // from the form the organiser filled in or from the seeder that runs next.
    const fmt: TournamentFormat = isTournamentFormat(format) ? format : "compass";
    const rotating = isRotatingPartners(fmt);

    if (!Array.isArray(names)) {
      return NextResponse.json({ error: "Entrant names are required" }, { status: 400 });
    }
    const invalidField = validateField(fmt, names.length);
    if (invalidField) {
      return NextResponse.json({ error: invalidField }, { status: 400 });
    }

    const amRounds = rotating ? Number(body.amRounds) || 0 : 0;
    if (amRounds !== 0 && (!Number.isInteger(amRounds) || amRounds < 1 || amRounds > MAX_AMERICANO_ROUNDS)) {
      return NextResponse.json({ error: `Rounds must be between 1 and ${MAX_AMERICANO_ROUNDS}` }, { status: 400 });
    }
    if (!pin || typeof pin !== "string" || pin.length < 4) {
      return NextResponse.json({ error: "PIN must be at least 4 digits/characters" }, { status: 400 });
    }
    // Two different PINs, doing two different jobs. `pin` is the coach PIN for
    // the event about to start; `organiserPin` authorises starting it at all.
    // They are separate so that handing the scoring PIN to eight coaches does
    // not also hand out the ability to wipe the draw and re-seed it.
    const organiserPin = typeof body.organiserPin === "string" ? body.organiserPin : "";
    const auth = await checkPin(req, "organiser", organiserPin);
    if (!auth.ok) return NextResponse.json({ error: auth.error }, { status: auth.status });
    const rules = readScoring(body);
    if (!rules.ok) return NextResponse.json({ error: rules.error }, { status: 400 });

    // Optionally arrange by seed so top seeds land in separate quarters (they only
    // meet in the semis/final). `seeds[i]` is the 1-based seed for `names[i]`; 0/null = unseeded.
    let orderedNames: string[] = names;
    if (fmt === "compass" && arrange && Array.isArray(seeds) && seeds.length === 16) {
      orderedNames = arrangeDraw(names.map((n: string, i: number) => ({ name: n, seed: Number(seeds[i]) || null })));
    }

    const rawCourts = Array.isArray(body.courtIds) ? body.courtIds.map(Number).filter((n: number) => Number.isInteger(n) && n >= 1 && n <= 12) : [];
    const courtIds: number[] = [...new Set<number>(rawCourts)].sort((a, b) => a - b);
    if (Array.isArray(body.courtIds) && courtIds.length === 0) {
      return NextResponse.json({ error: "Pick at least one court (numbers 1-12)" }, { status: 400 });
    }

    // Checked BEFORE the seed, with every other rejection. It used to be tested
    // after the draw had committed, where returning a 400 told the organiser
    // their tournament had not started when it had — and left them on a form
    // that could only try again, into a database that now refuses to re-seed.
    const nextOrganiser = typeof body.newOrganiserPin === "string" ? body.newOrganiserPin.trim() : "";
    if (nextOrganiser && nextOrganiser.length < 4) {
      return NextResponse.json({ error: "A new organiser PIN needs at least 4 characters" }, { status: 400 });
    }

    // The social this draw was set up from, if the organiser picked one on the
    // form. Validated the same way as everything else here and then taken on
    // trust: this is a record of which club event the night belongs to, not a
    // permission, so a wrong id costs a results hand-back and nothing more.
    //
    // Capped and trimmed because it is written straight into the config and
    // read back by the screens. The entrant roster is reduced to the two
    // fields that are actually used — the form has NTRP and registration
    // numbers too, and none of that belongs in this app's database.
    const socialEventId = typeof body.socialEventId === "string" && body.socialEventId.trim() ? body.socialEventId.trim().slice(0, 64) : null;
    const socialEventName = socialEventId && typeof body.socialEventName === "string" ? body.socialEventName.trim().slice(0, 120) || null : null;
    const socialEntrants = socialEventId && Array.isArray(body.socialEntrants)
      ? body.socialEntrants
          .filter((e: unknown): e is { name: string; memberId?: unknown } => !!e && typeof (e as { name?: unknown }).name === "string")
          .slice(0, 200)
          .map((e: { name: string; memberId?: unknown }) => ({
            name: e.name.trim().replace(/\s+/g, " ").slice(0, 80),
            memberId: typeof e.memberId === "string" && e.memberId.trim() ? e.memberId.trim().slice(0, 64) : null,
          }))
          .filter((e: { name: string }) => e.name.length > 0)
      : null;

    await seedTournament(prisma, orderedNames, {
      ...rules.scoring,
      amRounds,
      pin,
      format: fmt,
      discipline: discipline === "singles" ? "singles" : "doubles",
      courtIds: courtIds.length ? courtIds : undefined,
      // Two groups only; every other format ignores it.
      thirdPlace: fmt === "two-group" && body.thirdPlace === true,
      socialEventId,
      socialEventName,
      socialEntrants,
    });

    // Past this line the draw exists and the request has succeeded. Nothing
    // below may turn that into a failure, so each step reports what it managed
    // rather than throwing the whole answer away — the form needs to know
    // whether the PIN rotation landed, because it tells the organiser so.
    let organiserPinChanged = false;
    try {
      // The first event claims the installation, so the door locks behind the
      // organiser without them configuring anything. A rotation is only honoured
      // after the current PIN has been verified above.
      await claimOrganiser(organiserPin);
      if (nextOrganiser) {
        await setOrganiserPin(nextOrganiser);
        organiserPinChanged = true;
      }
    } catch (e) {
      console.error("Tournament seeded, but the organiser PIN could not be saved:", e);
    }
    try {
      await broadcastSnapshot();
      getIO()?.emit(EVENTS.TOURNAMENT_STARTED, {});
    } catch (e) {
      console.error("Tournament seeded, but the screens could not be told:", e);
    }

    return NextResponse.json({ ok: true, organiserPinChanged });
  } catch (e) {
    const message = e instanceof Error ? e.message : "Failed to start tournament";
    return NextResponse.json({ error: message }, { status: 400 });
  }
}
