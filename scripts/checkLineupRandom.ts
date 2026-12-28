// Random changes to a running draw, in any order, checked after every one.
//
// The named cases in checkLineup are the ones somebody thought of. This is for
// the rest: it swaps, places, scores and finishes at random and asks after each
// step whether the draw is still sound, then plays it to the end. It earned its
// place on its first run, by putting one person on two courts.
//
// The sequence is fixed, so a failure repeats. Needs a fresh database:
// `npm run check -- --only checkLineupRandom`.
const DEV_DB = `postgresql://postgres:postgres@127.0.0.1:${process.env.DEV_DB_PORT || 5433}/postgres?connection_limit=1`;
process.env.POSTGRES_PRISMA_URL = DEV_DB;
process.env.POSTGRES_URL_NON_POOLING = DEV_DB;
process.env.DATABASE_URL = DEV_DB;

import type { TournamentFormat } from "../src/lib/types";
import type { PlaceRef, ScoreChoice } from "../src/lib/bracket/lineup";

let failures = 0;
function check(name: string, cond: boolean, extra = "") {
  console.log(`${cond ? "PASS" : "FAIL"}  ${name}${extra ? ` — ${extra}` : ""}`);
  if (!cond) failures++;
}

const EIGHT = ["Ana", "Ben", "Cara", "Dan", "Eve", "Finn", "Gia", "Hugo"];
const SIXTEEN = Array.from({ length: 16 }, (_, i) => `Pair ${i + 1}`);

async function main() {
  const { prisma } = await import("../src/lib/db");
  const { seedTournament } = await import("../src/lib/bracket/seed");
  const { changeLineup, swapPlaces, placeEntrant, LineupRefusal } = await import("../src/lib/bracket/lineup");
  const { addPlayer, replacePlayer, withdrawPlayer } = await import("../src/lib/bracket/field");
  const { scorePoint, undoLastPoint } = await import("../src/lib/bracket/routing");
  const { getFullSnapshot } = await import("../src/lib/bracket/dto");
  const { computeStandings } = await import("../src/lib/standings");
  const { writeCourtStage } = await import("../src/lib/v2/server");
  const { resetV2State } = await import("../src/lib/v2/reset");
  const { POST } = await import("../src/app/api/lineup/route");

  const RACE = 4;
  async function seed(format: TournamentFormat, names: string[], rounds = 0, courtIds = [2, 3]) {
    await prisma.pointEvent.deleteMany({});
    await prisma.match.deleteMany({});
    await prisma.player.deleteMany({});
    await prisma.court.deleteMany({});
    await prisma.tournamentConfig.deleteMany({});
    await resetV2State(prisma);
    await seedTournament(prisma, names, {
      bestOfSets: 1,
      tiebreakMode: "race-to-16",
      raceTarget: RACE,
      amRounds: rounds,
      pin: "1234",
      format,
      courtIds,
    });
  }

  const all = () => prisma.match.findMany({ orderBy: [{ round: "asc" }, { posIndex: "asc" }] });
  const people = () => prisma.player.findMany({ orderBy: { seed: "asc" } });
  const id = async (name: string) => (await prisma.player.findFirstOrThrow({ where: { name, withdrawnAt: null } })).id;
  const points = (matchId: string) => prisma.pointEvent.count({ where: { matchId } });
  type Row = Awaited<ReturnType<typeof all>>[number];
  const inside = (m: Row) => [m.player1Id, m.player2Id, m.player1PartnerId, m.player2PartnerId].filter((x): x is string => !!x);

  async function find(a: string, b: string): Promise<Row> {
    const [ia, ib] = [await id(a), await id(b)];
    return (await all()).find((m) => m.round === 1 && [m.player1Id, m.player2Id].includes(ia) && [m.player1Id, m.player2Id].includes(ib))!;
  }
  /** Where somebody is standing in a match right now, whatever `m` said when it was read. */
  async function at(was: { id: string }, playerId: string): Promise<PlaceRef> {
    const m = await prisma.match.findUniqueOrThrow({ where: { id: was.id } });
    const f = (["player1Id", "player2Id", "player1PartnerId", "player2PartnerId"] as const).find((x) => m[x] === playerId);
    if (!f) throw new Error(`the check itself is wrong: ${playerId} is not in ${m.id}`);
    return { matchId: m.id, slot: f.startsWith("player1") ? 1 : 2, member: f.endsWith("PartnerId") ? 1 : 0, holds: playerId };
  }
  const swap = (a: PlaceRef, b: PlaceRef, s?: ScoreChoice) => changeLineup(prisma, (tx) => swapPlaces(tx, a, b, s));
  const place = (a: PlaceRef, who: string, s?: ScoreChoice) => changeLineup(prisma, (tx) => placeEntrant(tx, a, who, s));
  async function refusal(p: Promise<unknown>): Promise<{ message: string; code?: string }> {
    try {
      await p;
      return { message: "" };
    } catch (e) {
      return { message: e instanceof Error ? e.message : String(e), code: e instanceof LineupRefusal ? e.code : undefined };
    }
  }

  /** "" when the draw is sound, otherwise what is wrong with it. */
  async function broken(): Promise<string> {
    const rows = await all();
    const names = new Map((await people()).map((p) => [p.id, p.name]));
    for (const bracket of ["RR", "GA", "GB"]) {
      const group = rows.filter((m) => m.bracket === bracket && m.round === 1);
      const seen = new Set<string>();
      for (const m of group) {
        if (m.player1Id === m.player2Id) return `${names.get(m.player1Id!)} plays themselves`;
        const key = [m.player1Id, m.player2Id].sort().join();
        if (seen.has(key)) return `${key.split(",").map((x) => names.get(x)).join(" v ")} is drawn twice`;
        seen.add(key);
      }
    }
    for (const m of rows) if (new Set(inside(m)).size !== inside(m).length) return "somebody is on both sides of a match";
    const rounds = new Map<string, string[]>();
    // Finished matches are left out: somebody who has played may stand in for
    // a player who is missing, which is a second match in the same round.
    for (const m of rows.filter((x) => x.bracket === "AM" && x.status !== "completed")) {
      const key = `${m.round}`;
      rounds.set(key, [...(rounds.get(key) ?? []), ...inside(m)]);
    }
    for (const [r, ids] of rounds) if (new Set(ids).size !== ids.length) return `somebody is in round ${r} twice`;
    const live = rows.filter((m) => m.courtId && m.courtSlot === "current" && m.status !== "completed");
    const on = live.flatMap(inside);
    if (new Set(on).size !== on.length) return "somebody is on two courts";
    const slots = rows.filter((m) => m.courtId && m.courtSlot && m.status !== "completed").map((m) => `${m.courtId}${m.courtSlot}`);
    if (new Set(slots).size !== slots.length) return "two matches share a court";
    return "";
  }
  async function finish(m: { id: string }, winner: 1 | 2 = 1) {
    for (let i = 0; i < RACE * 2; i++) if ((await scorePoint(prisma, m.id, winner)).completed) return;
  }
  async function playOut(limit = 200): Promise<number> {
    let n = 0;
    for (; n < limit; n++) {
      const m = (await all()).find((x) => x.courtSlot === "current" && x.status !== "completed" && x.player1Id && x.player2Id);
      if (!m) break;
      await finish(m, n % 2 ? 1 : 2);
    }
    return n;
  }

  // --- anything, in any order ---------------------------------------------------------------------------
  let state = 20261228;
  const rnd = (n: number) => ((state = (state * 1103515245 + 12345) & 0x7fffffff) >> 8) % n;
  let made = 0;
  let cameOn = 0;
  let trouble = "";
  for (const [format, names, n] of [["round-robin", EIGHT.slice(0, 6), 0], ["two-group", EIGHT, 0], ["americano", [...EIGHT, "Iris"], 6]] as Array<[TournamentFormat, string[], number]>) {
    await seed(format, names, n);
    for (let i = 0; i < (format === "americano" ? 90 : 45) && !trouble; i++) {
      const open = (await all()).filter((m) => m.player1Id && m.player2Id);
      if (open.every((m) => m.status === "completed")) break;
      let [x, y] = [open[rnd(open.length)], open[rnd(open.length)]];
      const before = await prisma.pointEvent.count();
      const choice = ([undefined, "keep", "reset"] as const)[rnd(3)];
      let move = rnd(4);
      // Left to chance, this pairing never came up: a match on court, and
      // somebody free because theirs in the same round is finished.
      const going = open.find((m) => m.courtSlot === "current" && m.status !== "completed");
      const over = going && open.find((m) => m.round === going.round && m.status === "completed");
      if (format === "americano" && going && over && rnd(2) === 0) [x, y, move] = [going, over, 0];
      const px = inside(x)[rnd(inside(x).length)];
      const py = inside(y)[rnd(inside(y).length)];
      const closed = (await all()).filter((m) => m.status === "completed" && m.id !== x.id).map((m) => `${m.id}:${inside(m)}:${m.winnerId}`);
      const r = await refusal(move === 0 ? place(await at(x, px), py, choice) : swap(await at(x, px), await at(y, py), choice));
      if (!r.message) made++;
      if (r.message && (await prisma.pointEvent.count()) !== before) trouble = `a refused change lost points (${r.message})`;
      if (move === 0 && format === "americano") {
        const still = (await all()).map((m) => `${m.id}:${inside(m)}:${m.winnerId}`);
        if (closed.some((c) => !still.includes(c))) trouble = "bringing somebody on rewrote a finished match";
        if (!r.message && x.status !== "completed" && y.status === "completed" && x.round === y.round) cameOn++;
      }
      if (/Unique|Prisma|undefined|null/.test(r.message)) trouble = `an unexplained failure: ${r.message.slice(0, 120)}`;
      trouble ||= await broken();
      if (trouble) trouble = `${format}, step ${i}: ${trouble}`;
      const onCourt = (await all()).filter((m) => m.courtSlot === "current" && m.status !== "completed");
      if (onCourt.length && rnd(3) === 0) await finish(onCourt[rnd(onCourt.length)], rnd(2) ? 1 : 2);
      else if (onCourt.length) await scorePoint(prisma, onCourt[rnd(onCourt.length)].id, rnd(2) ? 1 : 2);
    }
    if (!trouble) {
      await playOut();
      const unfinished = (await all()).filter((m) => m.status !== "completed").length;
      if (unfinished) trouble = `${format} stopped with ${unfinished} matches left`;
    }
  }
  check("hundreds of random changes never break a draw", trouble === "", trouble || `${made} went through`);
  check("...and some of them brought on a player who had finished", cameOn > 0, `${cameOn}`);

  await prisma.$disconnect();
  console.log(failures ? `\n${failures} CHECK(S) FAILED` : "\nALL CHECKS PASSED");
  process.exitCode = failures ? 1 : 0;
}

main().catch((e) => {
  console.error("ERR", e instanceof Error ? e.stack : e);
  process.exitCode = 1;
});
