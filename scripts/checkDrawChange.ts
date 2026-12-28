// Turning a running event into a different kind of draw.
//
// It is one button over an evening that is already being played, so the checks
// are about what must survive it: the results that still mean something, the
// score of a match nobody stopped playing, the PINs, the courts and the social —
// and a record of anything that could not come across.
//
// Needs a fresh database: `npm run check -- --only checkDrawChange`.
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

const PAIRS = ["Ana / Ben", "Cara / Dan", "Eve / Finn", "Gia / Hugo", "Iris / Jon", "Kay / Leo"];

async function main() {
  const { prisma } = await import("../src/lib/db");
  const { seedTournament } = await import("../src/lib/bracket/seed");
  const { changeDraw } = await import("../src/lib/bracket/drawChange");
  const { countCarried } = await import("../src/lib/bracket/carry");
  const { toPeople, toPairs } = await import("../src/lib/bracket/entrants");
  const { scorePoint } = await import("../src/lib/bracket/routing");
  const { writeCourtStage } = await import("../src/lib/v2/server");
  const { computeStandings } = await import("../src/lib/standings");
  const { getFullSnapshot } = await import("../src/lib/bracket/dto");
  const { claimOrganiser } = await import("../src/lib/auth");
  const { POST } = await import("../src/app/api/draw/change/route");

  // --- names, without a database ----------------------------------------------
  check("pairs come apart into people", toPeople(["Ana / Ben", "Cara & Dan", "Eve and Finn", "Alexandra"]).join() === "Ana,Ben,Cara,Dan,Eve,Finn,Alexandra", toPeople(["Eve and Finn", "Alexandra"]).join());
  check("...and go back together", toPairs(["Ana", "Ben", "Cara"]).join() === "Ana / Ben,Cara");
  check("...without doubling anybody", toPeople(["Ana / Ben", "ben / Cara"]).join() === "Ana,Ben,Cara");

  await seedTournament(prisma, PAIRS, {
    bestOfSets: 1,
    tiebreakMode: "race-to-16",
    raceTarget: 6,
    pin: "4321",
    format: "round-robin",
    discipline: "doubles",
    courtIds: [2, 5],
    socialEventId: "social-1",
    socialEventName: "Tuesday Mixer",
  });
  const all = () => prisma.match.findMany({ include: { player1: true, player2: true }, orderBy: [{ bracket: "asc" }, { posIndex: "asc" }] });
  const current = async (court: number) => (await all()).find((m) => m.courtId === court && m.courtSlot === "current" && m.status !== "completed")!;
  const label = (m: { player1: { name: string } | null; player2: { name: string } | null }) => [m.player1!.name, m.player2!.name].sort().join(" v ");
  const win = async (id: string, side: 1 | 2) => { for (let i = 0; i < 20; i++) if ((await scorePoint(prisma, id, side)).completed) return; };

  // Three results, and a match still going on court 5 at 2–1.
  const results: Record<string, string> = {};
  for (let i = 0; i < 3; i++) {
    const m = await current(2);
    await win(m.id, i % 2 ? 1 : 2);
    results[label(m)] = (i % 2 ? m.player1 : m.player2)!.name;
  }
  const live = await current(5);
  for (const s of [1, 1, 2] as const) await scorePoint(prisma, live.id, s);
  await writeCourtStage(prisma, 5, { stage: "live", activeMatchId: live.id, coachName: "Sam" });

  // --- somebody extra, same kind of draw ------------------------------------------
  const same = await changeDraw(prisma, { format: "round-robin", names: [...PAIRS, "Mia / Nour"] });
  let rows = await all();
  check("a seventh pair makes it 21 matches", rows.length === 21, `${rows.length}`);
  check("every result came across", same.carried === 3 && rows.filter((m) => m.status === "completed").length === 3, `${same.carried}`);
  check("...with the same winners", Object.entries(results).every(([k, w]) => { const m = rows.find((x) => label(x) === k)!; return (m.winnerId === m.player1Id ? m.player1 : m.player2)!.name === w; }));
  check("...so nothing needed putting in the history", same.archivedId === null && (await prisma.archivedTournament.count()) === 0);
  const still = rows.find((m) => label(m) === label(live))!;
  check("the match on court carried on", still.status === "in_progress" && still.courtId === 5 && still.courtSlot === "current" && (await prisma.pointEvent.count({ where: { matchId: still.id } })) === 3, `${still.status} court ${still.courtId}`);
  const side = still.player1!.name === live.player1!.name ? 1 : 2;
  check("...with its points on the right sides", (await prisma.pointEvent.count({ where: { matchId: still.id, slot: side } })) === 2);
  const stage = await prisma.courtStage.findUnique({ where: { courtId: 5 } });
  check("...and its TV still showing it", stage?.stage === "live" && stage.activeMatchId === still.id && stage.coachName === "Sam", JSON.stringify(stage));
  let cfg = await prisma.tournamentConfig.findUniqueOrThrow({ where: { id: "default" } });
  check("the PIN, scoring, courts and social are as they were", cfg.pin === "4321" && cfg.raceTarget === 6 && cfg.socialEventId === "social-1" && (await prisma.court.findMany()).map((c) => c.id).sort().join() === "2,5");

  // --- into two groups ----------------------------------------------------------------
  const played = (await all()).filter((m) => m.status === "completed").map((m) => ({ side1: m.player1!.name, side2: m.player2!.name }));
  const expected = countCarried(played, "two-group", PAIRS);
  const groups = await changeDraw(prisma, { format: "two-group", names: PAIRS });
  rows = await all();
  check("two groups keep the meetings they share", groups.carried === expected && rows.filter((m) => m.status === "completed").length === expected, `${groups.carried} of ${played.length}`);
  check("...and the rest go into the history", expected === played.length ? groups.archivedId === null : (await prisma.archivedTournament.count()) === 1);
  for (let i = 0; i < 40; i++) {
    const m = (await current(2)) ?? (await current(5));
    if (!m) break;
    await win(m.id, 1);
  }
  check("...and the groups run to a final", (await all()).some((m) => m.bracket === "F" && m.status === "completed"));

  // --- into rotating partners --------------------------------------------------------------
  const before = await prisma.archivedTournament.count();
  const people = toPeople(PAIRS);
  const am = await changeDraw(prisma, { format: "americano", names: people, amRounds: 3, discipline: "singles" });
  rows = await all();
  cfg = await prisma.tournamentConfig.findUniqueOrThrow({ where: { id: "default" } });
  check("pairs become twelve people in an americano", cfg.format === "americano" && (await prisma.player.count()) === 12 && Math.max(...rows.map((m) => m.round)) === 3);
  check("...starting from nothing", am.carried === 0 && rows.every((m) => m.status !== "completed"));
  const kept = await prisma.archivedTournament.findFirst({ orderBy: { createdAt: "desc" } });
  check("...with the results so far kept", (await prisma.archivedTournament.count()) === before + 1 && /before the draw changed/.test(kept?.label ?? ""), kept?.label);
  check("...but nobody credited with winning half a night", (await prisma.memberResult.count()) === 0);
  check("...and tonight still belongs to its social", cfg.socialEventId === "social-1");
  check("both courts are playing", !!(await current(2)) && !!(await current(5)));

  // --- different scoring ----------------------------------------------------------------------
  await changeDraw(prisma, { format: "round-robin", names: PAIRS });
  await win((await current(2)).id, 1);
  const rescored = await changeDraw(prisma, { format: "round-robin", names: PAIRS, scoring: { bestOfSets: 1, tiebreakMode: "race-to-16", raceTarget: 10, serveEvery: 0, raceWinBy: 0, gamesPerSet: 0, goldenPoint: false } });
  check("results do not cross into different scoring", rescored.carried === 0 && rescored.archivedId !== null);

  // --- refusals ---------------------------------------------------------------------------------
  const refuse = async (c: Parameters<typeof changeDraw>[1]) => changeDraw(prisma, c).then(() => "", (e) => String(e.message));
  const countBefore = (await all()).length;
  const r1 = await refuse({ format: "compass", names: PAIRS });
  check("the wrong number of entrants is refused in words", /exactly 16/.test(r1), r1);
  const r2 = await refuse({ format: "round-robin", names: ["Ana", "ana", "Ben"] });
  check("the same name twice is refused", /twice/.test(r2), r2);
  check("...and the draw is untouched", (await all()).length === countBefore);
  await seedTournament(prisma, PAIRS, { bestOfSets: 1, tiebreakMode: "race-to-16", pin: "1111", format: "round-robin" }).then(
    () => check("Start still refuses a night that is running", false),
    (e) => check("Start still refuses a night that is running", /already started/.test(e.message), e.message)
  );

  // --- over the network ----------------------------------------------------------------------------
  await claimOrganiser("9876543210");
  const post = async (body: unknown) => {
    const res = await POST(new Request("http://x/api/draw/change", { method: "POST", body: JSON.stringify(body) }));
    return { status: res.status, body: await res.json() };
  };
  check("the coach PIN cannot change the draw", (await post({ pin: "4321", format: "americano", names: people })).status === 401);
  const ok = await post({ pin: "9876543210", format: "king-court", names: people, amRounds: 4 });
  check("the organiser PIN can", ok.status === 200, JSON.stringify(ok.body));
  check("...and the table starts with everybody in it", computeStandings((await getFullSnapshot(prisma)).matches).length === 12);
  check("a made-up format is refused", (await post({ pin: "9876543210", format: "chess", names: people })).status === 400);

  await prisma.$disconnect();
  console.log(failures ? `\n${failures} CHECK(S) FAILED` : "\nALL CHECKS PASSED");
  process.exitCode = failures ? 1 : 0;
}

main().catch((e) => {
  console.error("ERR", e instanceof Error ? e.stack : e);
  process.exitCode = 1;
});
