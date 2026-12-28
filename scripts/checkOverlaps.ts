// Two changes to the same evening that get in each other's way.
//
// Each of these works on its own and has its own suite. What went wrong was the
// second thing happening on top of the first: a result corrected after one of the
// players had gone home, a stand-in moved again, a tap sent twice, a match that
// finished while the draw was being changed. Every one of them was found by
// playing the evening out in an awkward order, and every one left a draw that
// looked fine until somebody was called to a court.
//
// Needs a fresh database: `npm run check -- --only checkOverlaps`.
const DEV_DB = `postgresql://postgres:postgres@127.0.0.1:${process.env.DEV_DB_PORT || 5433}/postgres?connection_limit=1`;
process.env.POSTGRES_PRISMA_URL = DEV_DB;
process.env.POSTGRES_URL_NON_POOLING = DEV_DB;
process.env.DATABASE_URL = DEV_DB;

import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import type { TournamentFormat } from "../src/lib/types";
import type { ScoreChoice } from "../src/lib/bracket/lineup";

let failures = 0;
function check(name: string, cond: boolean, extra = "") {
  console.log(`${cond ? "PASS" : "FAIL"}  ${name}${extra ? ` — ${extra}` : ""}`);
  if (!cond) failures++;
}

const EIGHT = ["Ana", "Ben", "Cara", "Dan", "Eve", "Finn", "Gia", "Hugo"];
const RACE = 4;

async function main() {
  const { prisma } = await import("../src/lib/db");
  const { seedTournament } = await import("../src/lib/bracket/seed");
  const { changeDraw } = await import("../src/lib/bracket/drawChange");
  const { changeLineup, swapPlaces, placeEntrant } = await import("../src/lib/bracket/lineup");
  const { addPlayer, replacePlayer, withdrawPlayer } = await import("../src/lib/bracket/field");
  const { applyManualScore, forceEndMatch, scorePoint, undoLastPoint } = await import("../src/lib/bracket/routing");
  const { archiveCurrentTournament } = await import("../src/lib/archive");
  const { claimOrganiser } = await import("../src/lib/auth");
  const { writeCourtStage } = await import("../src/lib/v2/server");
  const { resetV2State } = await import("../src/lib/v2/reset");
  const { POST: fieldRoute } = await import("../src/app/api/field/route");

  async function seed(format: TournamentFormat, names: string[], rounds = 0, extra: object = {}) {
    await prisma.pointEvent.deleteMany({});
    await prisma.match.deleteMany({});
    await prisma.player.deleteMany({});
    await prisma.court.deleteMany({});
    await prisma.tournamentConfig.deleteMany({});
    await prisma.archivedTournament.deleteMany({});
    await resetV2State(prisma);
    await seedTournament(prisma, names, {
      bestOfSets: 1,
      tiebreakMode: "race-to-16",
      raceTarget: RACE,
      amRounds: rounds,
      pin: "1234",
      format,
      courtIds: [2, 3],
      ...extra,
    });
  }

  const all = () =>
    prisma.match.findMany({
      include: { player1: true, player2: true, player1Partner: true, player2Partner: true },
      orderBy: [{ round: "asc" }, { posIndex: "asc" }],
    });
  type Row = Awaited<ReturnType<typeof all>>[number];
  const names = (m: Row) => [m.player1, m.player1Partner, m.player2, m.player2Partner].flatMap((p) => (p ? [p.name] : []));
  const label = (m: Row) => names(m).join(" ");
  const id = async (name: string) => (await prisma.player.findFirstOrThrow({ where: { name, withdrawnAt: null } })).id;
  const has = (m: Row, ...who: string[]) => who.every((w) => names(m).includes(w));
  const meeting = async (a: string, b: string) => (await all()).find((m) => m.bracket !== "AM" && m.round === 1 && has(m, a, b))!;
  const onCourt = async (court: number) => (await all()).find((m) => m.courtId === court && m.courtSlot === "current" && m.status !== "completed");
  const points = (matchId: string) => prisma.pointEvent.count({ where: { matchId } });
  /** Plays a match out for whoever is named. */
  async function win(m: Row, who: string) {
    const now = (await all()).find((x) => x.id === m.id)!;
    const side = [now.player1?.name, now.player1Partner?.name].includes(who) ? 1 : 2;
    for (let i = 0; i < RACE * 2; i++) if ((await scorePoint(prisma, m.id, side)).completed) return;
  }
  async function where(m: { id: string }, who: string) {
    const now = (await all()).find((x) => x.id === m.id)!;
    const slot: 1 | 2 = [now.player1?.name, now.player1Partner?.name].includes(who) ? 1 : 2;
    const member: 0 | 1 = [now.player1Partner?.name, now.player2Partner?.name].includes(who) ? 1 : 0;
    return { matchId: m.id, slot, member };
  }
  const place = async (m: Row, out: string, incoming: string, s?: ScoreChoice) => {
    const at = await where(m, out);
    const who = await id(incoming);
    return changeLineup(prisma, (tx) => placeEntrant(tx, at, who, s));
  };
  const swap = async (a: Row, wa: string, b: Row, wb: string, s?: ScoreChoice) => {
    const [pa, pb] = [await where(a, wa), await where(b, wb)];
    return changeLineup(prisma, (tx) => swapPlaces(tx, pa, pb, s));
  };
  const leave = async (who: string) => {
    const pid = await id(who);
    return prisma.$transaction((tx) => withdrawPlayer(tx, pid));
  };
  const standIn = async (out: string, incoming: string, s?: ScoreChoice) => {
    const pid = await id(out);
    return prisma.$transaction((tx) => replacePlayer(tx, pid, incoming, null, s));
  };
  const join = (who: string) => prisma.$transaction((tx) => addPlayer(tx, who, null));
  const refusal = (p: Promise<unknown>) => p.then(() => "", (e) => (e instanceof Error ? e.message : String(e)));

  /** Everybody who is called to two courts at once, or twice to one. */
  async function twice(): Promise<string> {
    const open = (await all()).filter((m) => m.status !== "completed" && m.courtId !== null);
    const seen = open.flatMap(names);
    return [...new Set(seen.filter((n, i) => seen.indexOf(n) !== i))].join();
  }

  // --- somebody who has gone home does not qualify ------------------------------------
  await seed("two-group", ["Ana", "Ben", "Cara", "Dan", "Eve", "Finn", "Gia", "Hugo"]);
  const groupOf = async (who: string) => (await all()).find((m) => (m.bracket === "GA" || m.bracket === "GB") && has(m, who))!.bracket;
  const ga = await groupOf("Ana");
  const mates = [...new Set((await all()).filter((m) => m.bracket === ga).flatMap(names))].filter((n) => n !== "Ana");
  await win(await meeting("Ana", mates[0]), "Ana");
  await win(await meeting("Ana", mates[1]), "Ana");
  await leave("Ana");
  for (const m of (await all()).filter((x) => x.bracket === "GA" || x.bracket === "GB")) if (m.status !== "completed") await win(m, names(m)[0]);
  let semis = (await all()).filter((m) => m.bracket === "SF");
  check("the semifinals are filled", semis.every((m) => m.player1Id && m.player2Id), semis.map(label).join(" / "));
  check("...without the player who left", !semis.some((m) => has(m, "Ana")), semis.map(label).join(" / "));

  await seed("round-robin", ["Ana", "Ben", "Cara", "Dan", "Eve"]);
  await win(await meeting("Ana", "Ben"), "Ana");
  await win(await meeting("Ana", "Cara"), "Ana");
  await leave("Ana");
  // Ben, Cara and Dan finish level with Ana on two wins.
  for (const [w, l] of [["Ben", "Cara"], ["Cara", "Dan"], ["Dan", "Ben"], ["Ben", "Eve"], ["Cara", "Eve"], ["Dan", "Eve"]] as const) {
    await win(await meeting(w, l), w);
  }
  const decider = (await all()).find((m) => m.bracket === "RR" && m.round === 2);
  check("a title play-off is between two who are still here", !!decider && !has(decider, "Ana"), decider ? label(decider) : "(none)");

  // --- a stand-in who is then moved in the queue --------------------------------------
  await seed("winner-court", EIGHT, 9);
  const opener = names((await all())[0]);
  const [first] = opener;
  await standIn(first, "Nora");
  await place((await all())[0], "Nora", EIGHT.find((n) => !opener.includes(n))!);
  const called = new Set<string>();
  let doubled = "";
  for (let i = 0; i < 9; i++) {
    const m = (await all()).find((x) => x.status !== "completed");
    if (!m) break;
    names(m).forEach((n) => called.add(n));
    if (new Set(names(m)).size !== 4) doubled ||= `round ${m.round}: ${label(m)}`;
    await win(m, names(m)[2]);
  }
  check("winner court never puts somebody on both sides", doubled === "", doubled);
  check("...and the stand-in gets their turn", called.has("Nora"), [...called].join());

  // --- a stand-in on two rungs --------------------------------------------------------
  await seed("king-court", EIGHT, 4);
  let [one, other] = (await all()).filter((m) => m.round === 1);
  const [done] = names(one);
  await win(one, done);
  await standIn(done, "Nora");
  const [missing] = names(other);
  const rung = await refusal(place(other, missing, "Nora"));
  check("king of the court will not put a stand-in on two rungs", /already played this round/.test(rung), rung || "(allowed)");
  await win(other, missing);
  const next = (await all()).filter((m) => m.round === 2);
  check("...and everybody is on the next ladder once", new Set(next.flatMap(names)).size === 8, next.map(label).join(" / "));

  // --- the same tap, sent twice -------------------------------------------------------
  await seed("round-robin", ["Ana", "Ben", "Cara", "Dan"]);
  let m = (await onCourt(2))!;
  for (let i = 0; i < 3; i++) await scorePoint(prisma, m.id, 1);
  await forceEndMatch(prisma, m.id, 2, "Injury");
  await undoLastPoint(prisma, m.id, 3, true);
  await undoLastPoint(prisma, m.id, 3, true);
  check("taking a retirement back twice keeps every point", (await points(m.id)) === 3, `${await points(m.id)}`);

  // --- a result taken back while its players are busy ---------------------------------
  await seed("round-robin", ["Ana", "Ben", "Cara", "Dan", "Eve"]);
  m = (await onCourt(2))!;
  await scorePoint(prisma, m.id, 1);
  await forceEndMatch(prisma, m.id, 1, "Injury");
  const mine = names(m);
  // Bring one of the two on somewhere else, and start it.
  let busy: Row | undefined;
  for (let i = 0; i < 12 && !busy; i++) {
    const now = [await onCourt(2), await onCourt(3)].filter((x): x is Row => !!x);
    busy = now.find((x) => names(x).some((n) => mine.includes(n)) && x.courtId === 3);
    if (!busy) await win(now.find((x) => x.courtId === 3) ?? now[0], names(now.find((x) => x.courtId === 3) ?? now[0])[0]);
  }
  await scorePoint(prisma, busy!.id, 1);
  const inUse = await refusal(undoLastPoint(prisma, m.id, undefined, true));
  check("a result is not reopened while its player is on another court", (await twice()) === "" && /court 3/.test(inUse), `${await twice()} ${inUse}`);
  check("...and nothing has moved", (await all()).find((x) => x.id === m.id)!.status === "completed");
  // The score itself can still be put right, because nobody has to play it again.
  const fixed = await applyManualScore(prisma, m.id, { completedSets: [{ a: 1, b: 4 }] }, true, true);
  const after = (await all()).find((x) => x.id === m.id)!;
  check("...but its score can still be corrected", fixed.completed && after.winnerId === after.player2Id && !after.forcedEnd && (await points(m.id)) === 5, `${after.status}`);
  check("...without touching the match on court", (await points(busy!.id)) === 1 && (await twice()) === "", await twice());

  // --- a wrong score noticed after the next round has begun ---------------------------
  for (const format of ["americano", "mexicano", "king-court"] as const) {
    await seed(format, EIGHT, 3);
    [one, other] = (await all()).filter((x) => x.round === 1);
    await win(one, names(one)[0]);
    await win(other, names(other)[0]);
    let second = (await all()).filter((x) => x.round === 2);
    // Nobody has started round two: a ladder is worked out again, a rota is left alone.
    await applyManualScore(prisma, one.id, { completedSets: [{ a: 2, b: 4 }] }, true, true);
    second = (await all()).filter((x) => x.round === 2);
    check(`${format}: a corrected score leaves a whole round two`, second.length === 2 && new Set(second.flatMap(names)).size === 8 && second.every((x) => x.status !== "pending"), second.map((x) => `${label(x)} ${x.status}`).join(" / "));
    if (format === "king-court") {
      const top = second.find((x) => x.posIndex === 0)!;
      const winnersOf = names(one.posIndex === 0 ? one : other);
      check("...with the ladder following the right winners", names(top).filter((n) => winnersOf.slice(one.posIndex === 0 ? 2 : 0, one.posIndex === 0 ? 4 : 2).includes(n)).length === 2, label(top));
    }
    await scorePoint(prisma, second[0].id, 1);
    const late = await refusal(applyManualScore(prisma, one.id, { completedSets: [{ a: 1, b: 4 }] }, true, true));
    check(`${format}: the same winner, another score, after round two starts`, late === "" && (await points(one.id)) === 5, late);
    const turned = await refusal(applyManualScore(prisma, one.id, { completedSets: [{ a: 4, b: 1 }] }, true, true));
    const now = (await all()).find((x) => x.id === one.id)!;
    if (format === "king-court") check("king-court: a different winner is refused once people have moved", /round/.test(turned) && now.winnerId === now.player2Id, turned || "(allowed)");
    else check(`${format}: a different winner too`, turned === "" && now.winnerId === now.player1Id, turned);
    check(`${format}: the round being played is left alone`, (await points(second[0].id)) === 1 && (await all()).filter((x) => x.round === 2).length === 2);
  }
  // A bracket sends its players on, so there a different winner matters and a different score does not.
  await seed("compass", Array.from({ length: 16 }, (_, i) => `Pair ${i + 1}`));
  const firsts = (await all()).filter((x) => x.round === 1 && x.bracket === "E" && x.player1Id);
  await win(firsts[0], firsts[0].player1!.name);
  await applyManualScore(prisma, firsts[0].id, { completedSets: [{ a: 2, b: 4 }] }, true, true);
  let sentOn = (await all()).filter((x) => x.id === firsts[0].feedWinnerMatchId || x.id === firsts[0].feedLoserMatchId);
  const has1 = (r: Row | undefined, who: string) => !!r && has(r, who);
  check("compass: correcting the winner moves the right pair on", has1(sentOn.find((x) => x.id === firsts[0].feedWinnerMatchId), firsts[0].player2!.name) && has1(sentOn.find((x) => x.id === firsts[0].feedLoserMatchId), firsts[0].player1!.name), sentOn.map(label).join(" / "));
  await win(firsts[1], firsts[1].player1!.name);
  await scorePoint(prisma, firsts[0].feedWinnerMatchId!, 1);
  check("...a score alone can be put right after they have moved on", (await refusal(applyManualScore(prisma, firsts[0].id, { completedSets: [{ a: 0, b: 4 }] }, true, true))) === "" && (await points(firsts[0].id)) === 4);
  const tooLate = await refusal(applyManualScore(prisma, firsts[0].id, { completedSets: [{ a: 4, b: 0 }] }, true, true));
  sentOn = (await all()).filter((x) => x.id === firsts[0].id);
  check("...but not who won", /already started/.test(tooLate) && sentOn[0].winnerId === firsts[0].player2Id && (await points(firsts[0].feedWinnerMatchId!)) === 1, tooLate || "(allowed)");

  const again = await refusal(applyManualScore(prisma, firsts[0].id, { completedSets: [{ a: 4, b: 1 }] }, true));
  check("a finished score is only changed by asking for that", /undo it first/i.test(again), again || "(allowed)");

  // --- the archive did not work -------------------------------------------------------
  await seed("round-robin", ["Ana", "Ben", "Cara", "Dan"]);
  await win((await onCourt(2))!, names((await onCourt(2))!)[0]);
  const failing = new Proxy(prisma, {
    get(target, key) {
      if (key !== "archivedTournament") return Reflect.get(target, key);
      return new Proxy(target.archivedTournament, {
        get: (t, k) => (k === "create" ? async () => { throw new Error("connection reset"); } : Reflect.get(t, k)),
      });
    },
  }) as typeof prisma;
  const lost = await refusal(changeDraw(failing, { format: "americano", names: ["Ana", "Ben", "Cara", "Dan"], amRounds: 3 }));
  check("results that could not be saved are not thrown away", lost !== "" && (await all()).some((x) => x.bracket === "RR" && x.status === "completed"), lost || "(changed)");

  // --- a match that finishes while the draw is changing ---------------------------------
  for (const to of ["round-robin", "americano"] as const) {
    await seed("round-robin", ["Ana", "Ben", "Cara", "Dan"]);
    await win((await onCourt(2))!, names((await onCourt(2))!)[0]);
    const late = (await onCourt(3)) ?? (await onCourt(2))!;
    let once = true;
    const slow = new Proxy(prisma, {
      get(target, key) {
        if (key !== "$transaction") return Reflect.get(target, key);
        return async (...args: unknown[]) => {
          if (once) {
            once = false;
            await win(late, names(late)[0]);
          }
          return (target.$transaction as (...a: unknown[]) => unknown)(...args);
        };
      },
    }) as typeof prisma;
    const said = await refusal(changeDraw(slow, { format: to, names: ["Ana", "Ben", "Cara", "Dan"], amRounds: 3 }));
    const kept = (await all()).filter((x) => x.status === "completed").length;
    const saved = ((await prisma.archivedTournament.findFirst({ orderBy: { createdAt: "desc" } }))?.results as unknown[] | undefined)?.length ?? 0;
    check(`a result that lands during the change is kept (${to})`, Math.max(kept, saved) === 2, `${kept} in the draw, ${saved} in the history ${said}`);
  }

  // --- the same person entered twice ---------------------------------------------------
  await seed("round-robin", ["Ana", "Ben", "Cara", "Dan"]);
  await join("Nora");
  const dup = await refusal(join(" nora "));
  check("somebody already in the draw is not added again", /already/.test(dup) && (await prisma.player.count()) === 5, dup || "(allowed)");
  const both = await refusal(standIn("Ana", "Cara"));
  check("...or put in for somebody else", /already/.test(both) && (await prisma.player.count({ where: { name: "Cara" } })) === 1, both || "(allowed)");
  check("the spelling of a name can still be put right", (await refusal(standIn("Ana", "ANA"))) === "" && (await prisma.player.count({ where: { name: "ANA" } })) === 1);
  await seed("americano", EIGHT, 5);
  const amDup = await refusal(standIn("Ana", "Cara"));
  check("the same goes for an americano", /already/.test(amDup), amDup || "(allowed)");

  // --- somebody who left comes back ------------------------------------------------------
  await seed("round-robin", ["Ana", "Ben", "Cara", "Dan", "Eve"]);
  await win(await meeting("Ana", "Ben"), "Ana");
  await leave("Ana");
  await join("Ana");
  let anas = (await all()).filter((x) => has(x, "Ana"));
  check("somebody who left can come back to their group", anas.length === 4 && (await prisma.player.count({ where: { name: "Ana" } })) === 1, anas.map(label).join(" / "));
  check("...with what they had already played", anas.filter((x) => x.status === "completed").length === 1);
  await seed("americano", EIGHT, 5);
  for (const x of (await all()).filter((r) => r.round === 1)) await win(x, names(x)[0]);
  await leave("Hugo");
  await join("Hugo");
  check("...and to an americano, on the same line of the table", (await prisma.player.count({ where: { name: "Hugo" } })) === 1 && (await all()).some((x) => x.round > 1 && has(x, "Hugo")));

  // --- correcting a result after somebody has left --------------------------------------
  for (const how of ["place", "drag"] as const) {
    await seed("round-robin", ["Ana", "Ben", "Cara", "Dan", "Eve"]);
    const wrong = await meeting("Ana", "Ben");
    await win(wrong, "Ana");
    await leave("Ben");
    if (how === "place") await place(wrong, "Ben", "Cara", "keep");
    else await swap(wrong, "Ben", await meeting("Ana", "Cara"), "Cara", "keep");
    const open = (await all()).filter((x) => x.status !== "completed" && has(x, "Ben"));
    const right = (await all()).find((x) => x.id === wrong.id)!;
    check(`a corrected result does not bring back somebody who left (${how})`, open.length === 0 && has(right, "Ana", "Cara") && right.winnerId === (await id("Ana")), open.map(label).join() || label(right));
    for (let i = 0; i < 12; i++) {
      const x = (await all()).find((r) => r.round === 1 && r.status !== "completed");
      if (!x) break;
      await win(x, names(x).sort()[0]);
    }
    check("...and the group finishes", (await all()).filter((x) => x.round === 1).every((x) => x.status === "completed"));
  }

  // --- one person, one place in a match --------------------------------------------------
  for (const format of ["americano", "mexicano"] as const) {
    await seed(format, EIGHT, 3);
    [one, other] = (await all()).filter((x) => x.round === 1);
    await win(one, names(one)[0]);
    const [helper] = names(one);
    const [away, , target] = names(other);
    await place(other, away, helper); // plays again, because somebody is missing
    const said = await refusal(swap(one, helper, other, target, "keep"));
    const now = (await all()).find((x) => x.id === other.id)!;
    check(`${format}: nobody is in one match twice`, new Set(names(now)).size === 4 && /already/.test(said), `${label(now)} ${said}`);
    // Somebody who has gone home is not put back on court by correcting a result.
    await seed(format, EIGHT, 3);
    [one, other] = (await all()).filter((x) => x.round === 1);
    await win(one, names(one)[0]);
    const [gone] = names(one);
    await standIn(gone, "Nora");
    const back = await refusal(swap(one, gone, other, names(other)[0], "keep"));
    check(`${format}: a result cannot send somebody who left back on court`, /has left/.test(back) && !(await all()).some((x) => x.status !== "completed" && has(x, gone)), back || "(allowed)");
  }

  // --- one evening, one set of results at the club --------------------------------------
  const sent: Array<{ eventRef: string }> = [];
  const club = createServer((req, res) => {
    let body = "";
    req.on("data", (c) => (body += c));
    req.on("end", () => {
      if (req.method === "POST") sent.push(JSON.parse(body));
      res.setHeader("Content-Type", "application/json");
      res.end(JSON.stringify({ ok: true }));
    });
  });
  await new Promise<void>((r) => club.listen(0, "127.0.0.1", r));
  process.env.ALHAYAT_API_URL = `http://127.0.0.1:${(club.address() as AddressInfo).port}`;
  process.env.ALHAYAT_INTERNAL_SECRET = "test-only";
  const four = ["Ana", "Ben", "Cara", "Dan"];
  const evening = { socialEventId: "social-7", socialEventName: "Tuesday Mixer" };
  await seed("round-robin", four, 0, evening);
  await win((await onCourt(2))!, names((await onCourt(2))!)[0]);
  await archiveCurrentTournament(prisma, "Tuesday so far");
  await changeDraw(prisma, { format: "americano", names: four, amRounds: 3 });
  const half = await prisma.archivedTournament.findFirstOrThrow();
  check("a saved half of a night says that is what it is", /^Tuesday so far \(before the draw changed\)$/.test(half.label), half.label);
  await win((await all())[0], names((await all())[0])[0]);
  await changeDraw(prisma, { format: "mexicano", names: four, amRounds: 3 });
  await win((await all())[0], names((await all())[0])[0]);
  await archiveCurrentTournament(prisma, "Tuesday");
  await archiveCurrentTournament(prisma);
  check("one social is sent as one set of results", sent.length === 3 && new Set(sent.map((s) => s.eventRef)).size === 1, `${sent.length} sent, ${new Set(sent.map((s) => s.eventRef)).size} different`);
  // A second draw for the same social is its own event, and must not write over the first.
  await prisma.tournamentConfig.deleteMany({});
  await seedTournament(prisma, four, { bestOfSets: 1, tiebreakMode: "race-to-16", raceTarget: RACE, pin: "1234", format: "round-robin", courtIds: [2, 3], ...evening });
  await win((await onCourt(2))!, names((await onCourt(2))!)[0]);
  await archiveCurrentTournament(prisma);
  check("...and a separate draw as another", new Set(sent.map((s) => s.eventRef)).size === 2);
  delete process.env.ALHAYAT_API_URL;
  delete process.env.ALHAYAT_INTERNAL_SECRET;
  await new Promise((r) => club.close(r));

  // --- a court TV whose match has gone ------------------------------------------------------
  await claimOrganiser("9876543210");
  for (const format of ["round-robin", "americano"] as const) {
    await seed(format, [...EIGHT, "Iris"], 5);
    const live = (await onCourt(2))!;
    await writeCourtStage(prisma, 2, { stage: "live", activeMatchId: live.id, coachName: "Sam" });
    const res = await fieldRoute(
      new Request("http://x/api/field", { method: "POST", body: JSON.stringify({ pin: "9876543210", action: "withdraw", playerId: live.player1Id }) })
    );
    const tv = await prisma.courtStage.findUniqueOrThrow({ where: { courtId: 2 } });
    const now = await onCourt(2);
    check(`${format}: the TV follows the court when its match goes`, res.status === 200 && tv.stage === "live" && !!now && tv.activeMatchId === now.id, `${res.status} ${tv.stage}`);
  }

  await prisma.$disconnect();
  console.log(failures ? `\n${failures} CHECK(S) FAILED` : "\nALL CHECKS PASSED");
  process.exitCode = failures ? 1 : 0;
}

main().catch((e) => {
  console.error("ERR", e instanceof Error ? e.stack : e);
  process.exitCode = 1;
});
