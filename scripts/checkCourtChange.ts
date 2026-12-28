// Changing the match on a court, the way a real evening needs it.
//
// Replays a social on two courts, 10 Nov 2026: a six-team round robin, and an
// organiser who spent the night editing the production database by hand
// because the control room's Change could not do any of what was asked.
//
//  - The club sent four people out who were not the four the queue called, and
//    the coach scored them on the console. One point in, Change disappeared —
//    the only ways out were to finish or retire a match nobody was playing.
//    Now it can be changed, and the score is wiped as it goes, but only when
//    the caller says so.
//  - A team merely QUEUED behind the other court's match counted as "on another
//    court", so with two courts nearly every swap was refused. Now only a team
//    actually out on a court blocks; their queued match goes back to the pool.
//  - A TV that was live dropped to the idle screen after a change and waited
//    for the coach to find Go Live again. Now it follows the court.
//
// RESTART `npm run dev:db` BEFORE EACH RUN.
const DEV_DB = `postgresql://postgres:postgres@127.0.0.1:${process.env.DEV_DB_PORT || 5433}/postgres?connection_limit=1`;
process.env.POSTGRES_PRISMA_URL = DEV_DB;
process.env.POSTGRES_URL_NON_POOLING = DEV_DB;
process.env.DATABASE_URL = DEV_DB;

export {};

let failures = 0;
function check(name: string, cond: boolean, extra = "") {
  console.log(`${cond ? "PASS" : "FAIL"}  ${name}${extra ? ` — ${extra}` : ""}`);
  if (!cond) failures++;
}

async function main() {
  const { prisma } = await import("../src/lib/db");
  const { seedTournament } = await import("../src/lib/bracket/seed");
  const { manualAssignCourt, rebalanceCourts } = await import("../src/lib/bracket/courts");
  const { changeCourtMatch } = await import("../src/lib/bracket/courtChange");
  const { scorePoint } = await import("../src/lib/bracket/routing");
  const { getFullSnapshot } = await import("../src/lib/bracket/dto");
  const { writeCourtStage } = await import("../src/lib/v2/server");
  const { canSwapOut, isPartScored, eligibleReplacements, unqueuedBy } = await import("../src/lib/v3/swap");

  await prisma.pointEvent.deleteMany({});
  await prisma.courtStage.deleteMany({});
  await prisma.match.deleteMany({});
  await prisma.player.deleteMany({});
  await prisma.tournamentConfig.deleteMany({});
  await prisma.court.deleteMany({});

  await seedTournament(
    prisma,
    ["Julia/Muhanned", "Khalid/Nadia", "Mohammed/Abdelrahman", "Drar/Somya", "Saif/Mahdy", "Delzad/Abood"],
    {
      bestOfSets: 1,
      tiebreakMode: "race-to-16",
      raceTarget: 16,
      serveEvery: 4,
      raceWinBy: 0,
      amRounds: 0,
      pin: "1234",
      format: "round-robin",
      discipline: "doubles",
      courtIds: [2, 3],
    }
  );
  await rebalanceCourts(prisma);

  const names = new Map((await prisma.player.findMany()).map((p) => [p.id, p.name]));
  const label = (m: { player1Id: string | null; player2Id: string | null }) =>
    `${names.get(m.player1Id ?? "")} v ${names.get(m.player2Id ?? "")}`;
  const front = (courtId: number) =>
    prisma.match.findFirstOrThrow({ where: { courtId, courtSlot: "current", status: { not: "completed" } } });
  const snapshot = async () => (await getFullSnapshot(prisma)).matches;

  /** No team on two courts, and none both playing and queued elsewhere. */
  async function nobodyTwice(): Promise<string> {
    const courted = await prisma.match.findMany({ where: { courtId: { not: null }, status: { not: "completed" } } });
    const seen = new Map<string, string>();
    for (const m of courted) {
      for (const pid of [m.player1Id, m.player2Id]) {
        if (!pid) continue;
        if (seen.has(pid)) return `${names.get(pid)} in ${seen.get(pid)} and ${label(m)}`;
        seen.set(pid, label(m));
      }
    }
    return "";
  }

  // --- 1. the wrong match was scored ----------------------------------------
  const wrong = await front(2);
  await writeCourtStage(prisma, 2, { stage: "live", activeMatchId: wrong.id });
  for (const slot of [1, 2, 1, 1, 2, 1, 2, 1] as const) await scorePoint(prisma, wrong.id, slot);

  let ms = await snapshot();
  const wrongDto = ms.find((m) => m.id === wrong.id)!;
  check("a scored match on a court can still be changed", canSwapOut(wrongDto));
  check("...and is known to be scored, so the sheet asks first", isPartScored(wrongDto), `${wrongDto.state.totalPoints} points`);

  const options = eligibleReplacements(ms, wrongDto);
  check("there is something to change it to", options.length > 0, `${options.length} options`);
  const right = options[0];

  let refused = "";
  await changeCourtMatch(prisma, right.id, 2, "current").catch((e) => (refused = String(e.message)));
  check("without being told to wipe the score, the change is refused", refused !== "", refused || "(accepted)");
  check("...and the scored match keeps its points", (await prisma.pointEvent.count({ where: { matchId: wrong.id } })) === 8);

  refused = "";
  await changeCourtMatch(prisma, right.id, 2, "current", { resetScore: true }).catch((e) => (refused = String(e.message)));
  check("told to wipe it, the change goes through", refused === "", refused);

  const wiped = await prisma.match.findUniqueOrThrow({ where: { id: wrong.id } });
  const placed = await prisma.match.findUniqueOrThrow({ where: { id: right.id } });
  check("the wrong match has no points left", (await prisma.pointEvent.count({ where: { matchId: wrong.id } })) === 0);
  check(
    "...is back in the queue, unstarted, to be played later from 0–0",
    wiped.status !== "in_progress" && wiped.startedAt === null && wiped.courtSlot !== "current",
    `${wiped.status} slot=${wiped.courtSlot}`
  );
  check("the chosen match is at the front of court 2", placed.courtId === 2 && placed.courtSlot === "current", label(placed));
  const stage2 = await prisma.courtStage.findUniqueOrThrow({ where: { courtId: 2 } });
  check(
    "court 2's TV stays live, on the new match",
    stage2.stage === "live" && stage2.activeMatchId === right.id,
    `${stage2.stage} ${stage2.activeMatchId === right.id ? "new match" : stage2.activeMatchId}`
  );
  check("nobody is on two courts", (await nobodyTwice()) === "", await nobodyTwice());

  // --- 2. a team queued on the other court -----------------------------------
  // Fill the queue the way a night does, then ask for a match whose team is
  // waiting in the other court's "next" slot.
  await rebalanceCourts(prisma);
  ms = await snapshot();
  const out3 = ms.find((m) => m.courtId === 3 && m.courtSlot === "current" && m.status !== "completed")!;
  const queuedAnywhere = ms.filter((m) => m.courtSlot === "next" && m.status !== "completed");
  check("the queue holds a match behind a court", queuedAnywhere.length > 0, queuedAnywhere.map((m) => `court ${m.courtId}: ${m.player1?.name} v ${m.player2?.name}`).join("; "));

  const stage3Before = await prisma.courtStage.findUnique({ where: { courtId: 3 } });
  const candidates = eligibleReplacements(ms, out3);
  const pulling = candidates.find((c) => unqueuedBy(ms, out3, c).length > 0);
  check("a match whose team is only queued elsewhere is offered", !!pulling, pulling ? `${pulling.player1?.name} v ${pulling.player2?.name}` : "(none offered)");

  if (pulling) {
    const bumped = unqueuedBy(ms, out3, pulling);
    refused = "";
    await changeCourtMatch(prisma, pulling.id, 3, "current").catch((e) => (refused = String(e.message)));
    check("...and the server accepts it", refused === "", refused);
    const now3 = await front(3);
    check("it is at the front of court 3", now3.id === pulling.id, label(now3));
    for (const b of bumped) {
      const row = await prisma.match.findUniqueOrThrow({ where: { id: b.id } });
      // Back in the open pool: one of its teams is playing on court 3 now, so
      // the rebalance cannot have queued it anywhere else either.
      check(`the queued ${label(row)} went back to the open queue`, row.courtId === null && row.status === "ready", `court ${row.courtId} ${row.courtSlot} ${row.status}`);
    }
    check("still nobody on two courts, or playing and queued at once", (await nobodyTwice()) === "", await nobodyTwice());
    const stage3After = await prisma.courtStage.findUnique({ where: { courtId: 3 } });
    check("an idle TV is left idle — going on air stays the coach's call", (stage3After?.stage ?? "idle") === (stage3Before?.stage ?? "idle"), stage3After?.stage ?? "no row");
  }

  // --- 3. the strict rule still holds where it should -------------------------
  // A team out on a court cannot be put on the other one, and a "next" slot
  // still refuses a team that is queued or playing anywhere.
  ms = await snapshot();
  const c2 = ms.find((m) => m.courtId === 2 && m.courtSlot === "current" && m.status !== "completed")!;
  const c3 = ms.find((m) => m.courtId === 3 && m.courtSlot === "current" && m.status !== "completed")!;
  const c2Teams = [c2.player1!.id, c2.player2!.id];
  const clashing = ms.find(
    (m) =>
      m.status === "ready" &&
      m.courtId === null &&
      [m.player1?.id, m.player2?.id].some((id) => id && c2Teams.includes(id)) &&
      ![m.player1?.id, m.player2?.id].some((id) => id && [c3.player1!.id, c3.player2!.id].includes(id))
  );
  if (clashing) {
    check("a match with a team out on court 2 is not offered for court 3", !eligibleReplacements(ms, c3).some((m) => m.id === clashing.id));
    refused = "";
    await manualAssignCourt(prisma, clashing.id, 3, "current").catch((e) => (refused = String(e.message)));
    check("...and the server refuses it", /already on court 2/.test(refused), refused || "(accepted)");
  }
  const anyReady = await prisma.match.findFirst({
    where: { status: "ready", courtId: null, OR: [{ player1Id: { in: c2Teams } }, { player2Id: { in: c2Teams } }] },
  });
  if (anyReady) {
    refused = "";
    await manualAssignCourt(prisma, anyReady.id, 3, "next").catch((e) => (refused = String(e.message)));
    check("a team playing on court 2 cannot be queued on court 3 either", refused !== "", refused || "(accepted)");
  }

  await prisma.$disconnect();
  console.log(failures ? `\n${failures} CHECK(S) FAILED` : "\nALL CHECKS PASSED");
  process.exitCode = failures ? 1 : 0;
}

main().catch(async (e) => {
  console.error("ERR", e instanceof Error ? e.message : e);
  process.exitCode = 1;
});
