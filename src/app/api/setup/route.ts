import { NextResponse } from "next/server";
import { prisma } from "@/lib/db";
import { seedTournament } from "@/lib/bracket/seed";
import { arrangeDraw } from "@/lib/bracket/seedArrange";
import { broadcastSnapshot } from "@/lib/broadcast";
import { isPointsRace, isRotatingPartners, type TournamentFormat } from "@/lib/types";
import { isTournamentFormat, validateField } from "@/lib/bracket/formats";
import { MAX_AMERICANO_ROUNDS } from "@/lib/bracket/americano";
import { claimOrganiser, setOrganiserPin } from "@/lib/auth";
import { checkPin } from "@/lib/rateLimit";
import { getIO, EVENTS } from "@/lib/socket";

export async function POST(req: Request) {
  try {
    const body = await req.json();
    const { names, bestOfSets, tiebreakMode, pin, seeds, arrange, format, discipline } = body;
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
    if (!["standard", "match-tiebreak", "advantage", "race-to-9", "race-to-16"].includes(tiebreakMode)) {
      return NextResponse.json({ error: "Invalid tiebreak mode" }, { status: 400 });
    }
    // Best-of must be ODD, or "best of" has no meaning: an even number of sets
    // can be split down the middle and the match has no winner. Seven and nine
    // are here because a club that asked for custom set lengths asks for long
    // matches next, and the engine's setsToWin handles any odd number already.
    const bestOf = Number(bestOfSets);
    if (!Number.isInteger(bestOf) || bestOf < 1 || bestOf > 9 || bestOf % 2 === 0) {
      return NextResponse.json({ error: "Best of must be an odd number from 1 to 9" }, { status: 400 });
    }

    // The race knobs only mean anything for the points-race formats; for the
    // set-based formats they are stored as 0 ("not configured") so a later
    // switch of format can't inherit a stale target. The set length is the
    // mirror image: it means nothing to a race, so a race stores 0 for it.
    let raceTarget = 0;
    let serveEvery = 0;
    let raceWinBy = 0;
    let gamesPerSet = 0;
    let goldenPoint = false;
    if (isPointsRace(tiebreakMode)) {
      raceTarget = Number(body.raceTarget) || 0;
      serveEvery = Number(body.serveEvery) || 0;
      if (raceTarget !== 0 && (!Number.isInteger(raceTarget) || raceTarget < 4 || raceTarget > 99)) {
        return NextResponse.json({ error: "The race target must be a whole number between 4 and 99" }, { status: 400 });
      }
      if (serveEvery !== 0 && (!Number.isInteger(serveEvery) || serveEvery < 1 || serveEvery > 10)) {
        return NextResponse.json({ error: "Serve change must be every 1 to 10 points" }, { status: 400 });
      }
      // Win-by-two only means something for "first to N"; the points-total rule
      // already ends on a fixed total, so a margin requirement has nothing to bite on.
      raceWinBy = tiebreakMode === "race-to-16" && Number(body.raceWinBy) === 2 ? 2 : 0;
    } else {
      gamesPerSet = Number(body.gamesPerSet) || 0;
      if (gamesPerSet !== 0 && (!Number.isInteger(gamesPerSet) || gamesPerSet < 2 || gamesPerSet > 9)) {
        return NextResponse.json({ error: "A set must be first to between 2 and 9 games" }, { status: 400 });
      }
      // No deuce. A race has no games in it, so it has no deuce to remove.
      goldenPoint = body.goldenPoint === true;
    }

    // Optionally arrange by seed so top seeds land in separate quarters (they only
    // meet in the semis/final). `seeds[i]` is the 1-based seed for `names[i]`; 0/null = unseeded.
    let orderedNames: string[] = names;
    if (fmt === "compass" && arrange && Array.isArray(seeds) && seeds.length === 16) {
      orderedNames = arrangeDraw(names.map((n: string, i: number) => ({ name: n, seed: Number(seeds[i]) || null })));
    }

    // A points race is one race, never a best-of-N. Allowing 3 or 5 here would
    // produce a hybrid the engine can't score sensibly (a points race for set 1,
    // then ordinary games for the rest), so pin it to a single set.
    const effectiveBestOf = isPointsRace(tiebreakMode) ? 1 : bestOf;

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
      bestOfSets: effectiveBestOf,
      tiebreakMode,
      raceTarget,
      serveEvery,
      raceWinBy,
      gamesPerSet,
      goldenPoint,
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
