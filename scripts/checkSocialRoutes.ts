// Who may read the club's registration list.
//
// These two routes are a proxy in front of the club admin system, holding its
// shared secret. What comes back is not what the rest of this app leaves open:
// the other unauthenticated reads are tournament state and names the court
// screens already show, and the rule they follow is that a roster "leaks
// nothing the court screens do not". This is the club's membership answering
// who signed up for what — people who never turn up to a draw included, with a
// coach's rating beside each name — and the deployment URL is on a television
// in the clubhouse.
//
// So both are behind the organiser PIN, and these checks are here because that
// is the kind of thing a later refactor quietly drops. The unauthenticated GET
// that survives is a boolean about how the server is configured, carrying no
// club data, because the setup page has to know whether to offer the panel
// before anybody has typed a PIN.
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

const ORG_PIN = "org-7788";

/** The admin API, stubbed, counting how often it was actually reached. */
function stubAdmin() {
  let calls = 0;
  const real = globalThis.fetch;
  globalThis.fetch = (async (input: RequestInfo | URL) => {
    calls++;
    const url = String(input);
    if (url.includes("/entrants")) {
      return new Response(
        JSON.stringify({
          event: { id: "sx-1", name: "Thursday Mixer" },
          entrants: [
            // The admin form carries a membership number. Compass must not.
            { name: "Ana Costa", memberId: "m-ana", regNo: "M-0101", ntrp: 3.5, isGuest: false },
            { name: "Walk Inson", memberId: null, regNo: null, ntrp: null, isGuest: true },
          ],
        }),
        { status: 200 }
      );
    }
    return new Response(
      JSON.stringify({ events: [{ id: "sx-1", name: "Thursday Mixer", startAt: "2026-10-31T15:00:00.000Z", registeredCount: 2 }] }),
      { status: 200 }
    );
  }) as typeof fetch;
  return {
    calls: () => calls,
    restore: () => {
      globalThis.fetch = real;
    },
  };
}

function post(body: unknown) {
  return new Request("http://localhost/api/socials", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
}

async function main() {
  // Imported here, not at the top: tsx emits CommonJS, so there is no
  // top-level await, and these must not load until the URLs above are set.
  const { prisma } = await import("../src/lib/db");
  const { claimOrganiser } = await import("../src/lib/auth");
  const list = await import("../src/app/api/socials/route");
  const entrants = await import("../src/app/api/socials/[id]/entrants/route");

  await prisma.pinAttempt.deleteMany({});
  await prisma.appSettings.deleteMany({});
  await claimOrganiser(ORG_PIN);

  process.env.ALHAYAT_API_URL = "https://example.invalid";
  process.env.ALHAYAT_INTERNAL_SECRET = "test-secret";
  const admin = stubAdmin();

  try {
    console.log("\n--- the open route says only how the server is set up ---");
    const probe = await (await list.GET()).json();
    check("it answers whether the link exists", probe.configured === true);
    // The boolean is the whole point of it staying open. A socials list here
    // would put the club's calendar back on the public internet by another
    // door.
    check("and nothing else", !("events" in probe), JSON.stringify(probe));
    check("so the admin system was never reached", admin.calls() === 0, String(admin.calls()));

    console.log("\n--- no PIN, no names ---");
    const anon = await list.POST(post({}));
    check("the list refuses an anonymous caller", anon.status === 401, String(anon.status));
    check("and does not leak the names in the error", !JSON.stringify(await anon.json()).includes("Thursday"));
    // The secret is attached server-side, so an unguarded route would spend
    // the club's own credentials on behalf of whoever asked.
    check("the admin system is still untouched", admin.calls() === 0, String(admin.calls()));

    const anonPeople = await entrants.POST(post({}), { params: { id: "sx-1" } });
    check("the registration list refuses one too", anonPeople.status === 401, String(anonPeople.status));
    check("and reached nobody to do it", admin.calls() === 0, String(admin.calls()));

    console.log("\n--- a wrong PIN is a wrong PIN ---");
    const wrong = await list.POST(post({ pin: "not-it" }));
    check("the list refuses it", wrong.status === 401, String(wrong.status));
    const wrongPeople = await entrants.POST(post({ pin: "not-it" }), { params: { id: "sx-1" } });
    check("the registration list refuses it", wrongPeople.status === 401, String(wrongPeople.status));
    check("neither spent a call on the admin system", admin.calls() === 0, String(admin.calls()));

    console.log("\n--- the organiser gets what they came for ---");
    const ok = await list.POST(post({ pin: ORG_PIN }));
    const okBody = await ok.json();
    check("the list answers", ok.status === 200 && okBody.events?.length === 1, JSON.stringify(okBody).slice(0, 120));

    const people = await entrants.POST(post({ pin: ORG_PIN }), { params: { id: "sx-1" } });
    const peopleBody = await people.json();
    check("and so does the registration list", people.status === 200 && peopleBody.entrants?.length === 2);
    // Guests are people on a court. A list that dropped them would send half a
    // social night home.
    check("guests included", peopleBody.entrants?.some((e: { isGuest: boolean }) => e.isGuest));
    // Membership numbers are the club's record-keeping, not a draw's business.
    // Nothing here reads one, and a field that is never read cannot be shown
    // to the wrong person or leaked by a route that forgets to check.
    check(
      "membership numbers never leave the admin system",
      !JSON.stringify(peopleBody).includes("M-0101") && peopleBody.entrants.every((e: Record<string, unknown>) => !("regNo" in e)),
      JSON.stringify(peopleBody.entrants?.[0])
    );
  } finally {
    admin.restore();
    delete process.env.ALHAYAT_API_URL;
    delete process.env.ALHAYAT_INTERNAL_SECRET;
  }

  console.log("\n--- an unlinked deployment offers nothing ---");
  const off = await (await list.GET()).json();
  check("the panel is not offered", off.configured === false, JSON.stringify(off));

  console.log(failures === 0 ? "\nAll social-route checks passed." : `\n${failures} check(s) failed.`);
  await prisma.$disconnect();
  process.exit(failures === 0 ? 0 : 1);
}

void main();
