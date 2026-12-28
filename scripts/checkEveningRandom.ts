// A whole evening in a random order, in every kind of draw.
//
// checkLineupRandom moves people about while points are scored. This one does
// everything else an evening holds at the same time: results corrected, taken
// back and retired, people leaving, coming back and standing in. Each of those
// is sound alone. What breaks a draw is the third thing done on top of two
// others, in an order nobody thought to write down.
//
// After every step the draw has to be one that could still be played, and at the
// end it is played, to the last match.
//
// The order is fixed by a seed, so a failure is the same failure tomorrow.
// CHECK_SEED tries another.
//
// Needs a fresh database: `npm run check -- --only checkEveningRandom`.
const DEV_DB = `postgresql://postgres:postgres@127.0.0.1:${process.env.DEV_DB_PORT || 5433}/postgres?connection_limit=1`;
process.env.POSTGRES_PRISMA_URL = DEV_DB;
process.env.POSTGRES_URL_NON_POOLING = DEV_DB;
process.env.DATABASE_URL = DEV_DB;

import type { TournamentFormat } from "../src/lib/types";
import type { ScoreChoice } from "../src/lib/bracket/lineup";

let failures = 0;
function check(name: string, cond: boolean, extra = "") {
  console.log(`${cond ? "PASS" : "FAIL"}  ${name}${extra ? ` — ${extra}` : ""}`);
  if (!cond) failures++;
}

const EIGHT = ["Ana", "Ben", "Cara", "Dan", "Eve", "Finn", "Gia", "Hugo"];
const RACE = 3;
const STEPS = Number(process.env.CHECK_STEPS || 45);

let state = Number(process.env.CHECK_SEED || 20261229);
const rnd = (n: number) => ((state = (state * 1103515245 + 12345) & 0x7fffffff) >> 8) % n;
const pick = <T,>(from: T[]): T | undefined => (from.length ? from[rnd(from.length)] : undefined);

const EVENINGS: Array<[TournamentFormat, string[], number]> = [
  ["round-robin", EIGHT.slice(0, 6), 0],
  ["two-group", EIGHT, 0],
  ["compass", Array.from({ length: 16 }, (_, i) => `Pair ${i + 1}`), 0],
  ["americano", [...EIGHT, "Iris"], 5],
  ["mexicano", [...EIGHT, "Iris", "Jon"], 5],
  ["king-court", EIGHT, 5],
  ["winner-court", EIGHT, 9],
  ["team-americano", EIGHT, 4],
  ["mixicano", EIGHT, 4],
  ["mixed-mexicano", EIGHT, 4],
];

async function main() {
  const { prisma } = await import("../src/lib/db");
  const { seedTournament } = await import("../src/lib/bracket/seed");
  const { changeLineup, swapPlaces, placeEntrant } = await import("../src/lib/bracket/lineup");
  const { addPlayer, replacePlayer, withdrawPlayer } = await import("../src/lib/bracket/field");
  const { applyManualScore, forceEndMatch, scorePoint, undoLastPoint } = await import("../src/lib/bracket/routing");
  const { openNextRotatingRound } = await import("../src/lib/bracket/rotatingRounds");
  const { resetV2State } = await import("../src/lib/v2/reset");

  const all = () => prisma.match.findMany({ orderBy: [{ round: "asc" }, { posIndex: "asc" }], include: { _count: { select: { points: true } } } });
  type Row = Awaited<ReturnType<typeof all>>[number];
  const FIELDS = ["player1Id", "player2Id", "player1PartnerId", "player2PartnerId"] as const;
  const inside = (m: Row) => FIELDS.map((f) => m[f]).filter((x): x is string => !!x);
  const ref = (m: Row, who: string) => {
    const f = FIELDS.find((x) => m[x] === who)!;
    return { matchId: m.id, slot: (f.startsWith("player1") ? 1 : 2) as 1 | 2, member: (f.endsWith("PartnerId") ? 1 : 0) as 0 | 1, holds: who };
  };
  const finish = async (m: { id: string }, side: 1 | 2) => {
    for (let i = 0; i < RACE * 2; i++) if ((await scorePoint(prisma, m.id, side)).completed) return;
  };

  let made = 0;
  let refused = 0;
  const did = new Map<string, number>();

  for (const [format, names, rounds] of EVENINGS) {
    await prisma.pointEvent.deleteMany({});
    await prisma.match.deleteMany({});
    await prisma.player.deleteMany({});
    await prisma.court.deleteMany({});
    await prisma.tournamentConfig.deleteMany({});
    await resetV2State(prisma);
    await seedTournament(prisma, names, { bestOfSets: 1, tiebreakMode: "race-to-16", raceTarget: RACE, amRounds: rounds, pin: "1234", format, courtIds: [2, 3] });

    // A result taken back after somebody has gone is theirs to finish or retire,
    // so those matches may name a person who has left.
    const reopened = new Set<string>();
    let guests = 0;

    /** "" when the draw could still be played, otherwise what is wrong with it. */
    const broken = async (): Promise<string> => {
      const rows = await all();
      const people = await prisma.player.findMany();
      const byId = new Map(people.map((p) => [p.id, p]));
      const called = (id: string) => byId.get(id)?.name ?? "nobody";
      const here = people.filter((p) => !p.withdrawnAt);
      if (new Set(here.map((p) => p.name)).size !== here.length) return "somebody is in the draw twice";
      const place = (id: string) => {
        let p = byId.get(id);
        while (p?.replacedById) p = byId.get(p.replacedById);
        return p?.id ?? id;
      };
      for (const m of rows) {
        const who = inside(m);
        const label = `round ${m.round} ${who.map(called).join(" ")}`;
        if (who.some((id) => !byId.has(id))) return `${label}: somebody who does not exist`;
        if (new Set(who).size !== who.length) return `${label}: one person twice`;
        if (m.status === "completed") {
          if (![m.player1Id, m.player2Id].includes(m.winnerId) || ![m.player1Id, m.player2Id].includes(m.loserId) || m.winnerId === m.loserId) return `${label}: the winner did not play`;
          if (!m.forcedEnd && m._count.points < RACE) return `${label}: finished on ${m._count.points} points`;
        } else {
          if (m.winnerId) return `${label}: won, but not finished`;
          if (!reopened.has(m.id) && who.some((id) => byId.get(id)!.withdrawnAt)) return `${label}: somebody who has left is still to play`;
        }
      }
      for (const bracket of ["RR", "GA", "GB"]) {
        const met = rows.filter((m) => m.bracket === bracket && m.round === 1).map((m) => [m.player1Id, m.player2Id].sort().join());
        if (new Set(met).size !== met.length) return `two in ${bracket} meet twice`;
      }
      const on = rows.filter((m) => m.courtSlot === "current" && m.courtId && m.status !== "completed").flatMap(inside);
      if (new Set(on).size !== on.length) return "somebody is on two courts";
      const slots = rows.filter((m) => m.courtId && m.courtSlot && m.status !== "completed").map((m) => `${m.courtId}${m.courtSlot}`);
      if (new Set(slots).size !== slots.length) return "two matches share a court";
      // On the ladder every place is on exactly one rung, whoever is standing in it.
      if (format === "king-court") {
        for (const r of new Set(rows.map((m) => m.round))) {
          const rung = rows.filter((m) => m.round === r).flatMap(inside).map(place);
          if (new Set(rung).size !== 8) return `round ${r} of the ladder has ${new Set(rung).size} of 8 people`;
        }
      }
      return "";
    };

    let trouble = "";
    let step = 0;
    for (; step < STEPS && !trouble; step++) {
      const rows = await all();
      const ready = rows.filter((m) => m.player1Id && m.player2Id);
      const live = ready.filter((m) => m.courtSlot === "current" && m.status !== "completed");
      const done = ready.filter((m) => m.status === "completed");
      const people = await prisma.player.findMany();
      const here = people.filter((p) => !p.withdrawnAt);
      const gone = people.filter((p) => p.withdrawnAt && !p.replacedById);
      const choice = ([undefined, "keep", "reset"] as Array<ScoreChoice | undefined>)[rnd(3)];
      const side = (rnd(2) + 1) as 1 | 2;
      const on = pick(live);
      const past = pick(done);
      const before = JSON.stringify([rows, people]);

      const moves: Array<[string, (() => Promise<unknown>) | null]> = [
        ["score", on ? () => scorePoint(prisma, on.id, side) : null],
        ["finish", on ? () => finish(on, side) : null],
        ["finish", on ? () => finish(on, side) : null],
        ["correct", past ? () => applyManualScore(prisma, past.id, { completedSets: [side === 1 ? { a: RACE, b: rnd(RACE) } : { a: rnd(RACE), b: RACE }] }, true, true) : null],
        ["take back", past ? () => undoLastPoint(prisma, past.id, undefined, true).then(() => reopened.add(past.id)) : null],
        ["retire", on ? () => forceEndMatch(prisma, on.id, side, "Injury") : null],
        ["other side", past?.forcedEnd ? () => forceEndMatch(prisma, past.id, side, "Injury") : null],
        ["leave", () => prisma.$transaction((tx) => withdrawPlayer(tx, pick(here)!.id)).then(() => prisma.$transaction((tx) => openNextRotatingRound(tx)))],
        ["come back", gone.length ? () => prisma.$transaction((tx) => addPlayer(tx, pick(gone)!.name, null)) : null],
        ["join", guests < 3 ? () => prisma.$transaction((tx) => addPlayer(tx, `Guest ${++guests}`, null)) : null],
        ["stand in", () => prisma.$transaction((tx) => replacePlayer(tx, pick(here)!.id, rnd(3) ? `Sub ${step}` : pick(here)!.name, null, choice))],
        ["trade", () => {
          const [x, y] = [pick(ready)!, pick(ready)!];
          return changeLineup(prisma, (tx) => swapPlaces(tx, ref(x, pick(inside(x))!), ref(y, pick(inside(y))!), choice));
        }],
        ["bring on", () => {
          const x = on && rnd(3) ? on : pick(ready)!;
          return changeLineup(prisma, (tx) => placeEntrant(tx, ref(x, pick(inside(x))!), pick(here)!.id, choice));
        }],
      ];
      const [what, go] = pick(moves)!;
      if (!go) continue;
      const said = await go().then(() => "", (e) => (e instanceof Error ? e.message : String(e)) || "no reason given");
      if (said) refused++;
      else {
        made++;
        did.set(what, (did.get(what) ?? 0) + 1);
      }
      if (/Unique|Prisma|undefined|null|Invalid|constraint/.test(said)) trouble = `an unexplained failure: ${said.slice(0, 160)}`;
      if (said && what !== "finish" && JSON.stringify([await all(), await prisma.player.findMany()]) !== before) trouble = `refused, but something changed: ${said}`;
      trouble ||= await broken();
      if (trouble) trouble = `step ${step}, ${what}: ${trouble}`;
    }

    // And then it is simply played out.
    for (let i = 0; i < 200 && !trouble; i++) {
      const m = (await all()).find((x) => x.courtSlot === "current" && x.status !== "completed" && x.player1Id && x.player2Id);
      if (!m) break;
      await finish(m, i % 2 ? 1 : 2);
      trouble = await broken();
      if (trouble) trouble = `playing out: ${trouble}`;
    }
    if (!trouble) {
      const rows = await all();
      const left = rows.filter((m) => m.status !== "completed").length;
      if (left) trouble = `stopped with ${left} matches left`;
      const last = Math.max(...rows.map((m) => m.round));
      if (rounds && last !== rounds) trouble = `stopped after round ${last} of ${rounds}`;
      if (format === "round-robin") {
        const here = await prisma.player.findMany({ where: { withdrawnAt: null } });
        const met = rows.filter((m) => m.round === 1 && inside(m).every((id) => here.some((p) => p.id === id))).length;
        if (met !== (here.length * (here.length - 1)) / 2) trouble = `${here.length} people, ${met} meetings`;
      }
    }
    check(`${format}: an evening in any order is still an evening`, trouble === "", trouble);
  }
  check("everything was tried", did.size >= 11, [...did].map(([k, n]) => `${k} ${n}`).join(", "));
  console.log(`${made} changes went through, ${refused} were refused`);

  await prisma.$disconnect();
  console.log(failures ? `\n${failures} CHECK(S) FAILED` : "\nALL CHECKS PASSED");
  process.exitCode = failures ? 1 : 0;
}

main().catch((e) => {
  console.error("ERR", e instanceof Error ? e.stack : e);
  process.exitCode = 1;
});
