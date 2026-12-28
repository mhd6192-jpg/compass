// The link to the club's admin system: tonight's social, its registrations,
// and the results going back.
//
// Two properties are worth a test here, and they are the two that would be
// invisible until somebody looked at the wrong record weeks later.
//
// The first is that a pair resolves to the people in it. Entrants are typed as
// "Ana/Ben" in most of the formats this club plays, so matching an entrant row
// whole against a registration list finds nobody, and the results go back
// naming strings. That failure looks like success: a 200, a stored row, and no
// member attached to anything.
//
// The second is that a draw seeded without a social does not inherit the last
// one. The config row is upserted rather than replaced, so an omitted field
// keeps the value it had: tonight's results would be filed against last week's
// event, and the two would read as one social played twice.
//
// RESTART `npm run dev:db` BEFORE EACH RUN.
import { PrismaClient } from "@prisma/client";
import { seedTournament } from "../src/lib/bracket/seed";
import { getFullSnapshot } from "../src/lib/bracket/dto";
import { scorePoint } from "../src/lib/bracket/routing";
import { archiveCurrentTournament } from "../src/lib/archive";
import { alhayatConfigured, memberIdsFor, socialsOn } from "../src/lib/alhayat";
import type { MatchDTO } from "../src/lib/types";

const DB_URL = `postgresql://postgres:postgres@127.0.0.1:${process.env.DEV_DB_PORT || 5433}/postgres?connection_limit=1`;
const prisma = new PrismaClient({ datasources: { db: { url: DB_URL } } });

let failures = 0;
function check(name: string, cond: boolean, extra = "") {
  console.log(`${cond ? "PASS" : "FAIL"}  ${name}${extra ? ` - ${extra}` : ""}`);
  if (!cond) failures++;
}

/**
 * The registration list, as the admin system would give it.
 *
 * Invented people. This repository is public, so no real member of the club
 * appears in a committed test - the same rule the rest of the suite follows.
 */
const ROSTER = [
  { name: "Ana Costa", memberId: "m-ana" },
  { name: "Ben Hart", memberId: "m-ben" },
  { name: "Cem Yilmaz", memberId: "m-cem" },
  { name: "Dia Rao", memberId: "m-dia" },
  { name: "Eli Mwangi", memberId: "m-eli" },
  { name: "Fay Noor", memberId: "m-fay" },
  { name: "Walk Inson", memberId: null },
];

function pureChecks() {
  console.log("\n--- entrant rows to the people in them ---");

  check("a person matches", memberIdsFor("Ana Costa", ROSTER).join() === "m-ana");
  // The one that matters: every doubles format enters a pair as one row.
  check("a slash pair gives both", memberIdsFor("Ana Costa/Ben Hart", ROSTER).join() === "m-ana,m-ben");
  check("an ampersand pair gives both", memberIdsFor("Ana Costa & Ben Hart", ROSTER).join() === "m-ana,m-ben");
  check("a spelled-out pair gives both", memberIdsFor("Cem Yilmaz and Dia Rao", ROSTER).join() === "m-cem,m-dia");
  check("a plus pair gives both", memberIdsFor("Ana Costa+Ben Hart", ROSTER).join() === "m-ana,m-ben");
  // Case and spacing differ between a registration form and a setup form every
  // single week, and are never what should decide this.
  check("case and spacing do not decide it", memberIdsFor("  ana   COSTA /ben hart ", ROSTER).join() === "m-ana,m-ben");
  // A guest is a real person on a court with no member record to point at.
  check("a guest resolves to nobody", memberIdsFor("Walk Inson", ROSTER).length === 0);
  check("a guest does not take a partner down", memberIdsFor("Ana Costa/Walk Inson", ROSTER).join() === "m-ana");
  check("a name nobody registered is absent", memberIdsFor("Nobody Here", ROSTER).length === 0);
  // One person entered on both halves is one person, not two.
  check("the same person twice is one", memberIdsFor("Ana Costa & Ana Costa", ROSTER).join() === "m-ana");
  check("an empty row is empty", memberIdsFor("", ROSTER).length === 0);
  check("no roster, no ids", memberIdsFor("Ana Costa", []).length === 0);
}

async function windowChecks() {
  console.log("\n--- the day asked for is the day the organiser is having ---");

  check("unconfigured, so nothing is called", !alhayatConfigured());

  const real = globalThis.fetch;
  let asked = "";
  process.env.ALHAYAT_API_URL = "https://example.invalid";
  process.env.ALHAYAT_INTERNAL_SECRET = "test-secret";
  globalThis.fetch = (async (input: RequestInfo | URL) => {
    asked = String(input);
    return new Response(JSON.stringify({ events: [] }), { status: 200 });
  }) as typeof fetch;

  try {
    check("configured once both variables are set", alhayatConfigured());
    // A social at 7pm in Muscat is four hours into the next UTC day. Asking
    // UTC-wise would file tonight's event under tomorrow, and show the
    // organiser an empty list while fourteen people walked in.
    const day = new Date(2026, 9, 31, 19, 30);
    await socialsOn(day);
    const url = new URL(asked);
    const from = new Date(url.searchParams.get("from") ?? "");
    const to = new Date(url.searchParams.get("to") ?? "");
    check(
      "the window opens at the organiser's own midnight",
      from.getFullYear() === 2026 && from.getMonth() === 9 && from.getDate() === 31 && from.getHours() === 0,
      from.toString()
    );
    check("and closes at the end of that same day", to.getDate() === 31 && to.getHours() === 23 && to.getMinutes() === 59, to.toString());
    check("so an evening social falls inside it", day >= from && day <= to);
  } finally {
    globalThis.fetch = real;
    delete process.env.ALHAYAT_API_URL;
    delete process.env.ALHAYAT_INTERNAL_SECRET;
  }
}

async function wipe() {
  await prisma.pointEvent.deleteMany({});
  await prisma.match.deleteMany({});
  await prisma.player.deleteMany({});
  await prisma.court.deleteMany({});
  await prisma.memberResult.deleteMany({});
  await prisma.archivedTournament.deleteMany({});
  await prisma.tournamentConfig.deleteMany({});
}

async function dbChecks() {
  console.log("\n--- a night filed against the social it was ---");
  await wipe();

  const entrants = ROSTER.map((p) => ({ name: p.name, memberId: p.memberId }));
  // Doubles pairs, which is how the club mostly plays and the shape that
  // matters here: four people, two entrant rows, one slash each.
  await seedTournament(prisma, ["Ana Costa/Ben Hart", "Cem Yilmaz/Dia Rao", "Eli Mwangi/Walk Inson"], {
    bestOfSets: 1,
    tiebreakMode: "race-to-16",
    raceTarget: 16,
    pin: "1234",
    format: "round-robin",
    discipline: "doubles",
    socialEventId: "sx-1",
    socialEventName: "Thursday Mixer",
    socialEntrants: entrants,
  });

  const cfg = await prisma.tournamentConfig.findUnique({ where: { id: "default" } });
  check("the draw knows its social", cfg?.socialEventId === "sx-1", String(cfg?.socialEventId));
  check("and its name, without asking again", cfg?.socialEventName === "Thursday Mixer");
  check("and who was registered for it", Array.isArray(cfg?.socialEntrants) && (cfg?.socialEntrants as unknown[]).length === 7);

  // Every match played out, so the table is a real one and the hand-back is
  // the whole night rather than a fragment of it.
  const snap = (await getFullSnapshot(prisma)) as unknown as { matches: MatchDTO[] };
  const toPlay = snap.matches.filter((m) => m.status !== "completed");
  if (toPlay.length === 0) return check("there are matches to play", false);
  for (const m of toPlay) {
    for (let i = 0; i < 16; i++) {
      const r = await scorePoint(prisma, m.id, 1);
      if (r.completed) break;
    }
  }

  // The hand-back, intercepted. What it is asked to send is the whole point of
  // the feature: the archive's own id as the ref, and real member ids behind
  // names that are pairs.
  const real = globalThis.fetch;
  let sent: { url: string; body: Record<string, unknown>; secret: string | null } | null = null;
  process.env.ALHAYAT_API_URL = "https://example.invalid";
  process.env.ALHAYAT_INTERNAL_SECRET = "test-secret";
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    sent = {
      url: String(input),
      body: JSON.parse(String(init?.body ?? "{}")),
      secret: new Headers(init?.headers).get("x-internal-secret"),
    };
    return new Response(JSON.stringify({ ok: true }), { status: 200 });
  }) as typeof fetch;

  let archivedId: string | null = null;
  try {
    archivedId = await archiveCurrentTournament(prisma);
  } finally {
    globalThis.fetch = real;
    delete process.env.ALHAYAT_API_URL;
    delete process.env.ALHAYAT_INTERNAL_SECRET;
  }

  const row = archivedId ? await prisma.archivedTournament.findUnique({ where: { id: archivedId } }) : null;
  check("the archive carries the social", row?.socialEventId === "sx-1");
  // The club calls it "Thursday Mixer", not "Round robin group".
  check("and is named after it by default", (row?.label ?? "").startsWith("Thursday Mixer"), row?.label ?? "");

  const posted = sent as { url: string; body: Record<string, unknown>; secret: string | null } | null;
  check("the social was told", !!posted, posted ? posted.url : "nothing was sent");
  if (posted) {
    check("at its own id", posted.url.includes("/internal/social-events/sx-1/results"));
    check("with the shared secret", posted.secret === "test-secret");
    // Saving again at the end of the night must update this entry rather than
    // leave a second account of the same social beside it.
    check("with the archive id as the ref", posted.body.eventRef === archivedId);
    const standings = (posted.body.standings ?? []) as { name: string; memberIds: string[]; won: number }[];
    check("every entrant is in the standings", standings.length === 3, String(standings.length));
    const named = standings.flatMap((s) => s.memberIds);
    // Five, not six: one of the three pairs has a guest in it, who has no
    // member record to point at and must not take their partner down with them.
    check("the pairs name the five registered members", named.length === 5, named.join(","));
    check("nobody is named twice", new Set(named).size === named.length, named.join(","));
    // Ranked, not in entry order: this is what the admin system files as the
    // result of the social, and position 1 has to be the pair that won it.
    check(
      "the table is in finishing order",
      standings.every((s, i) => i === 0 || standings[i - 1].won >= s.won),
      standings.map((s) => `${s.name}:${s.won}`).join(" | ")
    );
    check("and every rank is numbered from 1", standings.every((s, i) => (s as unknown as { rank: number }).rank === i + 1));
  }
}

async function teamFormatCheck() {
  console.log("\n--- a team night credits the people, not the team names ---");
  await wipe();

  // A team americano is decided by the TEAM table, so that is what the archive
  // keeps as its standings — and "Team 1" is not a person. Matching that
  // against a registration list names nobody, so for this whole family of
  // formats the hand-back would credit two strings and none of the eight
  // people who played, and report success doing it.
  const roster = [
    { name: "Ana Costa", memberId: "m-ana" },
    { name: "Ben Hart", memberId: "m-ben" },
    { name: "Cem Yilmaz", memberId: "m-cem" },
    { name: "Dia Rao", memberId: "m-dia" },
    { name: "Eli Mwangi", memberId: "m-eli" },
    { name: "Fay Noor", memberId: "m-fay" },
    { name: "Gus Pike", memberId: "m-gus" },
    { name: "Hal Reed", memberId: "m-hal" },
  ];

  await seedTournament(prisma, roster.map((p) => p.name), {
    bestOfSets: 1,
    tiebreakMode: "race-to-16",
    raceTarget: 16,
    pin: "1234",
    format: "team-americano",
    discipline: "doubles",
    socialEventId: "sx-2",
    socialEventName: "Club Teams Night",
    socialEntrants: roster,
  });

  const snap = (await getFullSnapshot(prisma)) as unknown as { matches: MatchDTO[] };
  for (const m of snap.matches.filter((x) => x.status !== "completed")) {
    for (let i = 0; i < 16; i++) {
      const r = await scorePoint(prisma, m.id, 1);
      if (r.completed) break;
    }
  }

  const real = globalThis.fetch;
  let body: Record<string, unknown> | null = null;
  process.env.ALHAYAT_API_URL = "https://example.invalid";
  process.env.ALHAYAT_INTERNAL_SECRET = "test-secret";
  globalThis.fetch = (async (_i: RequestInfo | URL, init?: RequestInit) => {
    body = JSON.parse(String(init?.body ?? "{}"));
    return new Response(JSON.stringify({ ok: true }), { status: 200 });
  }) as typeof fetch;
  try {
    await archiveCurrentTournament(prisma);
  } finally {
    globalThis.fetch = real;
    delete process.env.ALHAYAT_API_URL;
    delete process.env.ALHAYAT_INTERNAL_SECRET;
  }

  const sent = body as Record<string, unknown> | null;
  check("the social was told", !!sent);
  if (!sent) return;

  const standings = (sent.standings ?? []) as { name: string; memberIds: string[] }[];
  const players = (sent.players ?? null) as { name: string; memberIds: string[] }[] | null;

  // The team table is still the headline: it is what decided the night.
  check("the headline table is the teams", standings.length === 2, standings.map((s) => s.name).join(" | "));
  // And the people are sent beside it, which is the part that was missing.
  check("the people are sent as well", Array.isArray(players) && players.length === 8, String(players?.length));
  const named = (players ?? []).flatMap((p) => p.memberIds);
  check("and every one of them is a named member", named.length === 8, named.join(","));
  // Both of these read true of an empty array, which is precisely the state
  // this section exists to catch — so they assert the rows are there first.
  check("nobody is credited twice", named.length > 0 && new Set(named).size === named.length);
  check(
    "the players table is ranked from 1",
    !!players && players.length > 0 && players.every((p, i) => (p as unknown as { rank: number }).rank === i + 1)
  );
}

async function inheritanceCheck() {
  console.log("\n--- a draw with no social inherits nobody ---");
  // The config row survives in one case: re-seeding a draw that was set up and
  // never started. Its status is back to "setup", the upsert takes its update
  // branch, and every field the next seed leaves out keeps the value it had.
  await prisma.tournamentConfig.update({ where: { id: "default" }, data: { status: "setup" } });
  await prisma.pointEvent.deleteMany({});
  await prisma.match.deleteMany({});
  await prisma.player.deleteMany({});
  await prisma.court.deleteMany({});

  await seedTournament(prisma, ["Gus Pike/Hal Reed", "Ivy Soto/Jon Tate", "Kit Vale/Lou Wynn"], {
    bestOfSets: 1,
    tiebreakMode: "race-to-16",
    raceTarget: 16,
    pin: "1234",
    format: "round-robin",
    discipline: "doubles",
  });

  const after = await prisma.tournamentConfig.findUnique({ where: { id: "default" } });
  check("the old social is gone", after?.socialEventId === null, String(after?.socialEventId));
  check("its name too", after?.socialEventName === null, String(after?.socialEventName));
  check("and its registration list", after?.socialEntrants === null, JSON.stringify(after?.socialEntrants));
}

async function main() {
  pureChecks();
  await windowChecks();
  await dbChecks();
  await teamFormatCheck();
  await inheritanceCheck();
  console.log(failures === 0 ? "\nAll social-link checks passed." : `\n${failures} check(s) failed.`);
  await prisma.$disconnect();
  process.exit(failures === 0 ? 0 : 1);
}

void main();
