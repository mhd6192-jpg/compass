// Changing who plays whom after Start has been pressed.
//
// The draw used to be fixed the moment it was seeded. Teams put together wrongly,
// or four people on court who were not the four on the scoreboard, meant letting
// the match run under the wrong names and repairing the record afterwards.
//
// What has to hold, whatever is dragged where:
//
//  - a group still plays everybody exactly once;
//  - nobody is on two courts, or in two places in one round;
//  - a score is only ever kept or wiped because somebody said so;
//  - the same request sent twice does not put everybody back.
//
// checkLineupRandom throws random changes at the same rules.
//
// Needs a fresh database: `npm run check -- --only checkLineup`.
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

  // --- the example this was asked for with ----------------------------------------
  await seed("round-robin", ["One", "Two", "Three", "Four"]);
  const [one, two, three, four] = await Promise.all(["One", "Two", "Three", "Four"].map(id));
  let a = await find("One", "Two");
  let b = await find("Three", "Four");
  await swap(await at(a, two), await at(b, three));
  a = await prisma.match.findUniqueOrThrow({ where: { id: a.id } });
  b = await prisma.match.findUniqueOrThrow({ where: { id: b.id } });
  check("1 v 2 and 3 v 4 becomes 1 v 3 and 2 v 4", inside(a).sort().join() === [one, three].sort().join() && inside(b).sort().join() === [two, four].sort().join());
  check("...on the same two courts", a.courtId !== null && b.courtId !== null && a.courtId !== b.courtId, `${a.courtId}, ${b.courtId}`);
  check("...and the group still plays everybody once", (await broken()) === "" && (await all()).length === 6, await broken());

  // --- a retry on bad wifi ----------------------------------------------------------
  await seed("round-robin", ["One", "Two", "Three", "Four"]);
  a = await find("One", "Two");
  b = await find("Three", "Four");
  const [ra, rb] = [await at(a, await id("Two")), await at(b, await id("Three"))];
  await swap(ra, rb);
  const once = JSON.stringify((await all()).map((m) => [m.id, inside(m)]));
  await swap(ra, rb);
  check("the same request twice changes nothing the second time", JSON.stringify((await all()).map((m) => [m.id, inside(m)])) === once);
  const stale = await refusal(swap({ ...ra, holds: await id("Four") }, { ...rb, holds: await id("One") }));
  check("a change made from an out-of-date screen is refused", /just changed/.test(stale.message), stale.message);

  // --- a match with points on it ----------------------------------------------------
  await seed("round-robin", ["One", "Two", "Three", "Four", "Five"]);
  a = (await all()).find((m) => m.courtId === 2 && m.courtSlot === "current")!;
  b = (await all()).find((m) => m.courtId === 3 && m.courtSlot === "current")!;
  await writeCourtStage(prisma, 2, { stage: "live", activeMatchId: a.id });
  for (const s of [1, 1, 2] as const) await scorePoint(prisma, a.id, s);
  const [pa, pb] = [await at(a, a.player2Id!), await at(b, b.player1Id!)];
  const ask = await refusal(swap(pa, pb));
  check("a match with points on it asks before changing", ask.code === "score-choice", ask.message || "(allowed)");
  check("...and nothing has moved yet", (await points(a.id)) === 3 && (await prisma.match.findUniqueOrThrow({ where: { id: a.id } })).player2Id === a.player2Id);
  await swap(pa, pb, "keep");
  let now = await prisma.match.findUniqueOrThrow({ where: { id: a.id } });
  check("keep: the names change and the score stays", now.player2Id === b.player1Id && (await points(a.id)) === 3 && now.status === "in_progress", `${await points(a.id)} points`);
  check("...and the court's TV is still on it", (await prisma.courtStage.findUniqueOrThrow({ where: { courtId: 2 } })).activeMatchId === a.id);
  check("...with a sound draw", (await broken()) === "", await broken());
  const back = (await all()).find((m) => m.courtId === 3 && m.courtSlot === "current")!;
  await swap(await at(now, now.player2Id!), await at(back, inside(back).find((x) => !inside(now).includes(x))!), "reset");
  check("reset: the score is wiped", (await points(a.id)) === 0 && (await prisma.match.findUniqueOrThrow({ where: { id: a.id } })).status !== "in_progress");
  check("...with a sound draw", (await broken()) === "", await broken());

  // --- pairings that have already happened --------------------------------------------
  await seed("round-robin", ["One", "Two", "Three", "Four"]);
  await finish(await find("One", "Three"));
  a = await find("One", "Two");
  const played = await refusal(place(await at(a, await id("Two")), await id("Three")));
  check("two who have played cannot be drawn together again", /already played/.test(played.message), played.message || "(allowed)");

  // --- a finished match under the wrong names ------------------------------------------
  await seed("round-robin", ["One", "Two", "Three", "Four"]);
  a = await find("One", "Two");
  await finish(a, a.player1Id === (await id("One")) ? 1 : 2);
  const asked = await refusal(place(await at(a, await id("Two")), await id("Three")));
  check("a finished match asks whether the result should move", asked.code === "result-choice", asked.message || "(allowed)");
  await place(await at(a, await id("Two")), await id("Three"), "keep");
  now = await prisma.match.findUniqueOrThrow({ where: { id: a.id } });
  check("...and then it belongs to the right people", now.winnerId === (await id("One")) && now.loserId === (await id("Three")));
  const table = computeStandings((await getFullSnapshot(prisma)).matches);
  check("...in the table too", table.find((r) => r.name === "Three")?.lost === 1 && table.find((r) => r.name === "Two")?.played === 0);
  check("...and the pair it was wrongly under still have to play", (await find("One", "Two")).status !== "completed" && (await broken()) === "", await broken());

  // --- two groups --------------------------------------------------------------------
  await seed("two-group", EIGHT);
  let rows = await all();
  const ga = rows.filter((m) => m.bracket === "GA");
  const gb = rows.filter((m) => m.bracket === "GB");
  const [inA, inB] = [ga[0].player1Id!, gb[0].player1Id!];
  await swap(await at(ga[0], inA), await at(gb[0], inB));
  rows = await all();
  check("two entrants can change groups before they have played", rows.filter((m) => m.bracket === "GB" && inside(m).includes(inA)).length === 3 && rows.filter((m) => m.bracket === "GA" && inside(m).includes(inB)).length === 3);
  check("...with both groups still complete", (await broken()) === "", await broken());
  const first = rows.find((m) => m.bracket === "GA" && inside(m).includes(inB) && m.courtSlot === "current") ?? rows.find((m) => m.bracket === "GA")!;
  await finish(first);
  const other = (await all()).find((m) => m.bracket === "GB")!;
  const locked = await refusal(swap(await at(first, first.player1Id!), await at(other, other.player1Id!), "keep"));
  check("...but not once they have", /already played/.test(locked.message), locked.message || "(allowed)");
  await playOut();
  check("and the night still runs to a final", (await all()).some((m) => m.bracket === "F" && m.status === "completed"));

  // --- the compass bracket --------------------------------------------------------------
  await seed("compass", SIXTEEN);
  rows = (await all()).filter((m) => m.bracket === "E" && m.round === 1);
  const [m0, m1] = [rows[0], rows[1]];
  await swap(await at(m0, m0.player2Id!), await at(m1, m1.player1Id!));
  const after = (await all()).filter((m) => m.bracket === "E" && m.round === 1);
  check("a compass first round can be rearranged", after[0].player2Id === m1.player1Id && after[1].player1Id === m0.player2Id);
  check("...with everybody in it once", new Set(after.flatMap(inside)).size === 16);
  await finish(after[0]);
  const done = await prisma.match.findUniqueOrThrow({ where: { id: after[0].id } });
  const sentOn = await refusal(swap(await at(done, done.player1Id!), await at(after[2], after[2].player1Id!), "keep"));
  check("a result that has sent players on must be undone first", /Undo/.test(sentOn.message), sentOn.message || "(allowed)");
  await finish(after[1]);
  await finish(after[2]);
  await finish(after[3]);
  const semi = (await all()).filter((m) => m.bracket === "E" && m.round === 2);
  await swap(await at(semi[0], semi[0].player1Id!), await at(semi[1], semi[1].player1Id!));
  const evict = await refusal(undoLastPoint(prisma, after[0].id));
  check("undo cannot knock out somebody moved in by hand", /rearranged/.test(evict.message), evict.message || "(allowed)");

  // --- partners that change every round --------------------------------------------------
  await seed("americano", [...EIGHT, "Iris"], 4);
  rows = (await all()).filter((m) => m.round === 1);
  await scorePoint(prisma, rows[0].id, 1);
  await scorePoint(prisma, rows[0].id, 1);
  const [q1, q2] = [rows[0], rows[1]];
  await swap(await at(q2, q2.player1Id!), await at(q2, q2.player2PartnerId!));
  check("partners can be changed in a match while another is being played", (await broken()) === "", await broken());
  const benched = (await people()).find((p) => !rows.flatMap(inside).includes(p.id))!;
  const steppedOut = q2.player2Id!;
  const q2now = await prisma.match.findUniqueOrThrow({ where: { id: q2.id } });
  await place(await at(q2now, steppedOut), benched.id);
  check("somebody sitting out can come in", inside(await prisma.match.findUniqueOrThrow({ where: { id: q2.id } })).includes(benched.id) && (await broken()) === "", await broken());
  const cross = await refusal(swap(await at(q1, q1.player1Id!), await at(q2now, q2now.player1Id!)));
  check("trading with somebody mid-match asks about the score", cross.code === "score-choice", cross.message || "(allowed)");
  await swap(await at(q1, q1.player1Id!), await at(q2now, q2now.player1Id!), "keep");
  check("...and keeps it when told to", (await points(q1.id)) === 2 && (await broken()) === "", await broken());
  const later = (await all()).find((m) => m.round === 2)!;
  const elsewhere = inside(later).find((x) => x !== benched.id)!;
  const apart = await refusal(swap(await at(q2now, benched.id), await at(later, elsewhere)));
  check("people cannot trade between rounds", /different rounds/.test(apart.message), apart.message || "(allowed)");
  await playOut();
  check("and the americano plays out to the end", (await all()).every((m) => m.status === "completed") && (await broken()) === "", await broken());

  // --- somebody who has finished comes on for somebody who is missing -------------------------
  // Found on a phone, not here. The first version read it as a trade, put the
  // missing player into the FINISHED match, and gave them its points.
  for (const format of ["americano", "mexicano"] as TournamentFormat[]) {
    await seed(format, EIGHT, 3);
    const [over, live] = (await all()).filter((m) => m.round === 1);
    await finish(over);
    await scorePoint(prisma, live.id, 1);
    await scorePoint(prisma, live.id, 2);
    const was = await prisma.match.findUniqueOrThrow({ where: { id: over.id } });
    const comesOn = was.player2PartnerId!;
    const missing = live.player1Id!;
    const onlyLive = await refusal(place(await at(live, missing), comesOn));
    check(`${format}: bringing on somebody who has finished asks about the live score`, onlyLive.code === "score-choice", onlyLive.message || "(allowed)");
    await place(await at(live, missing), comesOn, "keep");
    const now = await prisma.match.findUniqueOrThrow({ where: { id: over.id } });
    check("...and the match they finished is untouched", inside(now).join() === inside(was).join() && now.winnerId === was.winnerId);
    const liveNow = await prisma.match.findUniqueOrThrow({ where: { id: live.id } });
    check("...while the live one has them, with its score", inside(liveNow).includes(comesOn) && !inside(liveNow).includes(missing) && (await points(live.id)) === 2);
    await finish(live);
    const played = (who: string) => all().then((rs) => rs.filter((m) => m.round === 1 && m.status === "completed" && inside(m).includes(who)).length);
    check("...so one has played twice and the other not at all", (await played(comesOn)) === 2 && (await played(missing)) === 0);
    const second = (await all()).filter((m) => m.round === 2);
    check("...and the next round has everybody in it once", second.length === 2 && new Set(second.flatMap(inside)).size === 8, `${second.length} matches`);
    await playOut();
    check("...and the night plays out", (await all()).every((m) => m.status === "completed") && (await broken()) === "", await broken());
  }

  await seed("americano", EIGHT, 3);
  {
    const [over, live] = (await all()).filter((m) => m.round === 1);
    await finish(over);
    await scorePoint(prisma, live.id, 1);
    const [x, y] = [await at(over, over.player1Id!), await at(live, live.player1Id!)];
    for (const [a, b, way] of [[x, y, "finished first"], [y, x, "live first"]] as const) {
      const ask = await refusal(swap(a, b));
      check(`trading with a name in a finished match asks about the result (${way})`, ask.code === "result-choice", ask.message || "(allowed)");
    }
  }

  await seed("king-court", EIGHT, 3);
  {
    const [over, live] = (await all()).filter((m) => m.round === 1);
    await finish(over);
    const no = await refusal(place(await at(live, live.player1Id!), over.player1Id!, "keep"));
    check("king of the court will not move somebody from two results at once", /already played this round/.test(no.message), no.message || "(allowed)");
  }

  // --- the formats with sides ---------------------------------------------------------------
  await seed("team-americano", EIGHT, 3);
  const t = (await all()).find((m) => m.round === 1)!;
  const sides = await refusal(swap(await at(t, t.player1Id!), await at(t, t.player2Id!)));
  check("a team event will not put two teams in one pair", /same side/.test(sides.message), sides.message || "(allowed)");
  const t2 = (await all()).filter((m) => m.round === 1)[1];
  await swap(await at(t, t.player1Id!), await at(t2, t2.player1Id!));
  check("...but teammates can trade matches", (await broken()) === "", await broken());

  // --- ladders and queues, whose next round comes from this one ---------------------------------
  await seed("king-court", EIGHT, 4);
  rows = (await all()).filter((m) => m.round === 1);
  await swap(await at(rows[0], rows[0].player1Id!), await at(rows[1], rows[1].player2Id!));
  await playOut();
  check("king of the court carries on from a changed round", (await all()).length === 8 && (await all()).every((m) => m.status === "completed") && (await broken()) === "", `${(await all()).length} matches ${await broken()}`);

  await seed("winner-court", EIGHT, 9);
  const w = (await all())[0];
  const waiting = (await people()).filter((p) => !inside(w).includes(p.id));
  await place(await at(w, w.player2Id!), waiting[0].id);
  await playOut();
  const wc = await all();
  check("winner court takes a change before its first result", wc.length === 9 && (await broken()) === "" && new Set(wc.flatMap(inside)).size === 8, `${wc.length} matches, ${new Set(wc.flatMap(inside)).size} played ${await broken()}`);
  await seed("winner-court", EIGHT, 9);
  await finish((await all())[0]);
  const w2 = (await all()).find((m) => m.status !== "completed")!;
  const bench = (await people()).find((p) => !inside(w2).includes(p.id))!;
  const queue = await refusal(place(await at(w2, w2.player2Id!), bench.id));
  check("...and says to substitute after that", /Substitute/.test(queue.message), queue.message || "(allowed)");

  // --- one player is missing ---------------------------------------------------------------------
  await seed("round-robin", ["One", "Two", "Three", "Four"]);
  a = (await all()).find((m) => m.courtId === 2 && m.courtSlot === "current")!;
  await finish(a);
  const left = await prisma.player.findUniqueOrThrow({ where: { id: a.player1Id! } });
  await prisma.$transaction((tx) => replacePlayer(tx, left.id, "Stand-in", null));
  const standings = computeStandings((await getFullSnapshot(prisma)).matches);
  check("a substitute takes over an entry in a group", standings.length === 4 && standings.some((r) => r.name === "Stand-in" && r.won === 1), standings.map((r) => `${r.name} ${r.won}`).join(", "));
  const mid = (await all()).find((m) => m.courtSlot === "current" && m.status !== "completed")!;
  await scorePoint(prisma, mid.id, 1);
  const midAsk = await refusal(prisma.$transaction((tx) => replacePlayer(tx, mid.player1Id!, "Late", null)));
  check("...in the middle of a match it asks about the score", midAsk.code === "score-choice", midAsk.message || "(allowed)");
  await prisma.$transaction((tx) => replacePlayer(tx, mid.player1Id!, "Late", null, "keep"));
  check("...and can carry it on", (await points(mid.id)) === 1 && !!(await prisma.player.findFirst({ where: { name: "Late" } })));

  await seed("winner-court", EIGHT, 9);
  const live = (await all())[0];
  await scorePoint(prisma, live.id, 1);
  const inj = await prisma.$transaction((tx) => replacePlayer(tx, live.player1Id!, "Stand-in", null, "keep"));
  check("a rotating format takes a substitute mid-match", inside((await all())[0]).includes(inj.incomingId) && (await points(live.id)) === 1);
  await playOut();
  const wr = await all();
  check("...and the queue still works to the end", wr.length === 9 && (await broken()) === "" && !wr.some((m) => inside(m).includes(live.player1Id!)), await broken());

  // --- the field changes size ------------------------------------------------------------------------
  await seed("round-robin", ["One", "Two", "Three", "Four"]);
  await finish((await all()).find((m) => m.courtSlot === "current")!);
  const joined = await prisma.$transaction((tx) => addPlayer(tx, "Five", null));
  check("a latecomer joins a group", (await all()).length === 10 && joined.playing === 5 && (await broken()) === "", `${(await all()).length} matches ${await broken()}`);
  const quits = await id("Four");
  const playedBefore = (await all()).filter((m) => m.status === "completed" && inside(m).includes(quits)).length;
  const went = await prisma.$transaction((tx) => withdrawPlayer(tx, quits));
  rows = await all();
  check("somebody can leave a group", went.remaining === 4 && rows.filter((m) => inside(m).includes(quits)).length === playedBefore, `${rows.length} matches`);
  await playOut();
  check("...and the group finishes without them", (await all()).every((m) => m.status === "completed"));
  await seed("round-robin", ["One", "Two", "Three"]);
  const three3 = await refusal(prisma.$transaction((tx) => withdrawPlayer(tx, one)));
  check("somebody not in this draw cannot leave it", three3.message !== "", three3.message || "(allowed)");
  const smallest = await refusal(prisma.$transaction(async (tx) => withdrawPlayer(tx, (await tx.player.findFirstOrThrow()).id)));
  check("a group of three cannot lose one", /at least 3/.test(smallest.message), smallest.message || "(allowed)");

  await seed("two-group", ["A", "B", "C", "D", "E", "F", "G"]);
  await prisma.$transaction((tx) => addPlayer(tx, "H", null));
  rows = await all();
  check("a latecomer joins the smaller of two groups", rows.filter((m) => m.bracket === "GA").length === 6 && rows.filter((m) => m.bracket === "GB").length === 6 && (await broken()) === "", await broken());
  await playOut();
  check("...and it runs to a final", (await all()).some((m) => m.bracket === "F" && m.status === "completed"));

  // --- over the network ---------------------------------------------------------------------------------
  await seed("round-robin", ["One", "Two", "Three", "Four"]);
  a = (await all()).find((m) => m.courtId === 2 && m.courtSlot === "current")!;
  b = (await all()).find((m) => m.courtId === 3 && m.courtSlot === "current")!;
  await scorePoint(prisma, a.id, 1);
  const post = async (body: unknown) => {
    const res = await POST(new Request("http://x/api/lineup", { method: "POST", body: JSON.stringify(body) }));
    return { status: res.status, body: (await res.json()) as { error?: string; code?: string } };
  };
  const send = { action: "swap", a: await at(a, a.player2Id!), b: await at(b, b.player1Id!) };
  check("no PIN, no change", (await post(send)).status === 401);
  const q = await post({ ...send, pin: "1234" });
  check("the route passes the question on", q.status === 400 && q.body.code === "score-choice", JSON.stringify(q));
  check("...and the answer back", (await post({ ...send, pin: "1234", scores: "keep" })).status === 200 && (await broken()) === "", await broken());
  check("nonsense is refused, not guessed at", (await post({ pin: "1234", action: "swap", a: { matchId: 4 }, b: null })).status === 400);

  await prisma.$disconnect();
  console.log(failures ? `\n${failures} CHECK(S) FAILED` : "\nALL CHECKS PASSED");
  process.exitCode = failures ? 1 : 0;
}

main().catch((e) => {
  console.error("ERR", e instanceof Error ? e.stack : e);
  process.exitCode = 1;
});
