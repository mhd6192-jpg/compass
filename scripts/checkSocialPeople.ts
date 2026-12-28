// The people who come to socials, kept so they can be added to a draw in a tap.
//
// The admin system is stood in for here by a year of invented socials. What has
// to hold: everybody who ever registered can be found, counted once however they
// are spelled this week; a cancelled registration goes away; an outage empties
// nothing; and none of it can be read without the organiser PIN.
//
// Needs a fresh database: `npm run check -- --only checkSocialPeople`.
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

const DAY = 24 * 60 * 60 * 1000;
const NOW = Date.now();
type Person = { name: string; memberId: string | null; ntrp: number | null; isGuest: boolean };
const member = (n: string, id: string, ntrp: number | null = null): Person => ({ name: n, memberId: id, ntrp, isGuest: false });
const guest = (n: string): Person => ({ name: n, memberId: null, ntrp: null, isGuest: true });

async function main() {
  const { prisma } = await import("../src/lib/db");
  const { claimOrganiser } = await import("../src/lib/auth");
  const { resolveMembers } = await import("../src/lib/members");
  const { readDirectory } = await import("../src/lib/socialPeople");
  const people = await import("../src/app/api/socials/people/route");
  const sync = await import("../src/app/api/socials/sync/route");
  await claimOrganiser("org-7788");
  process.env.ALHAYAT_API_URL = "https://example.invalid";
  process.env.ALHAYAT_INTERNAL_SECRET = "test-secret";

  // The club, as the admin system has it.
  const club: Array<{ id: string; name: string; at: number; who: Person[] }> = [
    { id: "next", name: "Friday Mixer", at: NOW + 3 * DAY, who: [member("Ana Costa", "m1", 3.5), member("Ben Ode", "m2"), guest("Walk Inson")] },
    { id: "lastweek", name: "Tuesday Mixer", at: NOW - 7 * DAY, who: [member("Ana Costa", "m1", 3.5), member("Cara Lim", "m3", 4), guest("walk  inson")] },
    { id: "spring", name: "Spring Social", at: NOW - 200 * DAY, who: [member("Ana Maria Costa", "m1", 3), member("Dan Roe", "m4")] },
  ];
  let calls = 0;
  let down = false;
  const lists: string[] = [];
  globalThis.fetch = (async (input: RequestInfo | URL) => {
    calls++;
    if (down) throw new Error("connection refused");
    const url = new URL(String(input));
    const one = /social-events\/([^/]+)\/entrants/.exec(url.pathname);
    if (one) {
      lists.push(one[1]);
      const e = club.find((x) => x.id === one[1])!;
      return Response.json({ event: { id: e.id, name: e.name }, entrants: e.who });
    }
    const [from, to] = [Date.parse(url.searchParams.get("from")!), Date.parse(url.searchParams.get("to")!)];
    if (to - from > 31 * DAY) return new Response("too long", { status: 400 });
    return Response.json({
      events: club.filter((e) => e.at >= from && e.at <= to).map((e) => ({ id: e.id, name: e.name, startAt: new Date(e.at).toISOString(), registeredCount: e.who.length })),
    });
  }) as typeof fetch;

  const ask = async (route: { POST: (r: Request) => Promise<Response> }, body: unknown) => {
    const res = await route.POST(new Request("http://x/", { method: "POST", body: JSON.stringify(body) }));
    return { status: res.status, body: await res.json() };
  };
  const pin = "org-7788";

  // --- who may ask -----------------------------------------------------------
  check("no PIN, no names", (await ask(people, {})).status === 401 && (await ask(sync, { pin: "1234" })).status === 401);
  check("...and the admin system is not even asked", calls === 0);

  // --- the first reading -------------------------------------------------------
  let step = await ask(sync, { pin });
  check("the first step covers what is coming up", step.body.reached && step.body.socials === 1, JSON.stringify(step.body));
  let dir = await readDirectory(prisma);
  check("tonight's people are there straight away", dir.people.length === 3 && dir.socials[0].id === "next" && dir.socials[0].people.length === 3);
  check("...but a social that has not happened is not attendance", dir.people.every((p) => p.socials === 0));

  for (let i = 0; i < 12 && step.body.next; i++) step = await ask(sync, { pin, before: step.body.next });
  dir = await readDirectory(prisma);
  const find = (n: string) => dir.people.find((p) => p.name === n);
  check("a year back, everybody who came is in the list", dir.people.length === 5 && !!find("Dan Roe"), dir.people.map((p) => p.name).join(", "));
  check("a member whose name changed is one person, under today's name", find("Ana Costa")?.socials === 2 && !find("Ana Maria Costa"), JSON.stringify(find("Ana Costa")));
  check("...with today's level", find("Ana Costa")?.ntrp === 3.5);
  check("a guest is matched by name, however it is spaced", dir.people.filter((p) => /walk/i.test(p.name)).length === 1);
  check("the most regular come first", dir.people[0].name === "Ana Costa", dir.people[0].name);

  // --- reading again -----------------------------------------------------------
  lists.length = 0;
  let before: string | undefined;
  for (let i = 0; i < 12; i++) before = (await ask(sync, { pin, before })).body.next;
  check("a social that is over is not read again", !lists.includes("spring") && lists.includes("next"), lists.join(","));

  club[0].who = club[0].who.filter((p) => p.name !== "Ben Ode");
  await ask(sync, { pin });
  dir = await readDirectory(prisma);
  check("somebody who cancels comes off the night", dir.socials.find((s) => s.id === "next")?.people.length === 2);
  check("...but can still be found", dir.people.some((p) => p.name === "Ben Ode"));

  down = true;
  const out = await ask(sync, { pin });
  dir = await readDirectory(prisma);
  check("an outage changes nothing", out.body.reached === false && dir.people.length === 5 && dir.socials.length === 3, JSON.stringify(out.body));
  down = false;
  club.splice(0, 1);
  await ask(sync, { pin });
  dir = await readDirectory(prisma);
  check("a social taken off the calendar goes", !dir.socials.some((s) => s.id === "next"));

  // --- people this app knows already ----------------------------------------------
  await resolveMembers(prisma, ["Ana Costa", "Zed Only-Here"]);
  dir = await readDirectory(prisma);
  check("people from past draws are offered too, once each", dir.people.filter((p) => p.name === "Ana Costa").length === 1 && dir.people.some((p) => p.name === "Zed Only-Here"));

  // --- before the tables exist --------------------------------------------------------
  await prisma.$executeRawUnsafe(`DROP TABLE "SocialAttendance", "SocialEvent", "SocialPerson"`);
  const bare = await ask(people, { pin });
  check("without the tables the list is still people from past draws", bare.status === 200 && bare.body.ready === false && bare.body.people.length === 2, JSON.stringify(bare.body).slice(0, 80));
  const bareSync = await ask(sync, { pin });
  check("...and reading says what is missing instead of failing", bareSync.status === 200 && bareSync.body.ready === false, JSON.stringify(bareSync.body));

  await prisma.$disconnect();
  console.log(failures ? `\n${failures} CHECK(S) FAILED` : "\nALL CHECKS PASSED");
  process.exitCode = failures ? 1 : 0;
}

main().catch((e) => {
  console.error("ERR", e instanceof Error ? e.stack : e);
  process.exitCode = 1;
});
