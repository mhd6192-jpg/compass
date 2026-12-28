// Runs the whole check suite with one command.
//
//   npm run check       every pure-logic suite (fast, no database)
//   npm run check:db    the database-backed flows as well
//
// The database flows are the reason this exists. PGlite serves every connection
// from one shared session, and a full flow leaves that session unusable — so
// each one needs a freshly started database or it dies on connect with "Server
// has closed the connection". Doing that by hand is a dozen manual restarts and
// is easy to get wrong halfway through; this does it for you, one clean
// database per flow, and reports the lot at the end.
//
// Suites run a few at a time. Each database flow gets its own port and its own
// throwaway copy of an empty database in the system temp folder, so they cannot
// see each other — and so your own `.pglite-dev/` is never touched, whatever is
// in it and whether or not a dev server is using it.
//
//   npm run check -- --only checkField,checkTwoGroup     just these suites
import { spawn } from "node:child_process";
import { createConnection, createServer } from "node:net";
import { cpSync, mkdtempSync, rmSync } from "node:fs";
import { cpus, freemem, tmpdir } from "node:os";
import { join } from "node:path";

/** Pure logic: no database, so these can all run back to back. */
const LOGIC = [
  ["checkFormats", "the format registry"],
  ["checkAmericano", "americano rotation"],
  ["checkCourtsInUse", "courts a field can actually fill"],
  ["checkKingCourt", "king-of-the-court ladder"],
  ["checkWinnerCourt", "winner-court queue"],
  ["checkTeamAmericano", "team americano schedule"],
  ["checkMixicano", "mixicano schedule"],
  ["checkMixedMexicano", "mixed mexicano pairing"],
  ["checkMixedTeamAmericano", "mixed team americano schedule"],
  ["checkFlexRace", "configurable race + match point"],
  ["checkSetLength", "sets of the length the club chose"],
  ["checkSetupGuards", "the setup screen describes the event it will run"],
  ["checkNumberFields", "the number boxes an organiser types into"],
  ["checkRace16", "the historical race rules"],
  ["checkDecider", "round-robin play-off"],
  ["checkTwoGroup", "two groups → semis → final"],
  ["checkOutbox429", "a lockout never eats queued points"],
  ["checkExport", "results that can leave the building"],
  ["checkCallout", "calling players who have wandered off"],
  ["checkStrengthOrder", "entry order from past results"],
  ["checkFreshness", "a screen admits when it stops updating"],
  ["checkPlayerCard", "whose score is whose on the player card"],
  ["checkScorePad", "the network can never disable scoring"],
  ["checkEntrantWord", "the screens call an entrant what the event calls it"],
  ["checkRetiredScore", "a retirement keeps the points that were played"],
  ["checkStandingsTables", "the phone and the wall rank you in the same table"],
  ["checkBandClearance", "the not-updating band never covers a control"],
  ["checkV2Parity", "v2 has not fallen behind v3 where they share code"],
  ["checkCourtScreen", "a court shows and scores only the match on it"],
  ["checkTallyWording", "points or games, wherever a screen says it out loud"],
  ["checkScoreColumns", "every number on a screen is under the right word"],
  ["checkScoreEntry", "typing a score in on the coach's phone"],
  ["checkOpening", "the draw the setup form shows is the one Start makes"],
  ["checkTypedScores", "scores a coach types in rather than taps out"],
  ["testNew", "seeding and score entry"],
];

/** Each of these needs its own fresh database. */
const DB = [
  ["checkAuth", "who may write"],
  ["checkRateLimit", "PIN guessing is slowed, coaches are not"],
  ["checkRosters", "saved entrant lists"],
  ["checkArchive", "past events survive a reset"],
  ["checkSocialLink", "the club social a night belongs to"],
  ["checkSocialRoutes", "who may read the club's registration list"],
  ["checkSocialPeople", "the social crowd, searchable from any draw"],
  ["checkMembers", "who plays here, across events"],
  ["checkField", "late arrivals, early leavers, stand-ins"],
  ["checkLineup", "changing who plays whom after Start, in every kind of draw"],
  ["checkLineupRandom", "random line-up changes never break a draw"],
  ["checkDrawChange", "a running event drawn again as something else"],
  ["checkOverlaps", "two changes to one evening that get in each other's way"],
  ["checkEveningRandom", "everything an evening holds, in a random order"],
  ["checkRenameGuard", "a rename can never land on the wrong person"],
  ["checkForcedEnd", "a walkover called for the wrong side can be corrected"],
  ["checkCourtCalls", "when a court was called, and what may be put on one"],
  ["checkCourtChange", "changing a court's match, scored or not, and the TV following it"],
  ["checkPointRefusals", "a refusal the server means, against a fault it suffered"],
  ["checkStateRev", "the polling revision misses nothing"],
  ["checkAmericanoFlow", "americano end to end"],
  ["checkRotatingSets", "rotating formats played as sets"],
  ["checkMexicano", "mexicano end to end"],
  ["checkKingCourtFlow", "king of the court end to end"],
  ["checkWinnerCourtFlow", "winner court end to end"],
  ["checkTeamAmericanoFlow", "team americano end to end"],
  ["checkMixicanoFlow", "mixicano end to end"],
  ["checkMixedMexicanoFlow", "mixed mexicano end to end"],
  ["checkMixedAmericanoFlow", "mixed americano end to end"],
  ["checkMixedTeamAmericanoFlow", "mixed team americano end to end"],
];

const GREEN = "\u001b[32m";
const RED = "\u001b[31m";
const DIM = "\u001b[2m";
const OFF = "\u001b[0m";

const TSX = join("node_modules", "tsx", "dist", "cli.mjs");
const PRISMA = join("node_modules", "prisma", "build", "index.js");

/** A PGlite, a Prisma engine and a tsx process come to about this much between them. */
const DB_FLOW_BYTES = 700 * 1024 * 1024;

/** Enough at once to be quick, never so many that the machine starts swapping. */
const LOGIC_AT_ONCE = Math.max(1, Math.min(4, Math.floor(cpus().length / 2)));
const DB_AT_ONCE = Math.max(1, Math.min(4, Math.floor(cpus().length / 2), Math.floor(freemem() / DB_FLOW_BYTES)));

function run(args, env = {}) {
  return new Promise((resolve) => {
    const child = spawn(process.execPath, args, { env: { ...process.env, ...env } });
    let out = "";
    child.stdout?.on("data", (d) => (out += d));
    child.stderr?.on("data", (d) => (out += d));
    const began = Date.now();
    child.on("close", (code) => resolve({ code: code ?? 1, out, ms: Date.now() - began }));
  });
}

/** Runs `job` over every item, at most `limit` at a time. */
async function pool(items, limit, job) {
  const queue = [...items];
  await Promise.all(
    Array.from({ length: Math.min(limit, queue.length) }, async () => {
      while (queue.length) await job(queue.shift());
    })
  );
}

function portOpen(port) {
  return new Promise((resolve) => {
    const s = createConnection({ port, host: "127.0.0.1" });
    s.on("connect", () => {
      s.end();
      resolve(true);
    });
    s.on("error", () => resolve(false));
    setTimeout(() => {
      s.destroy();
      resolve(false);
    }, 400);
  });
}

/** A port nobody is on, chosen by the system rather than guessed at. */
function freePort() {
  return new Promise((resolve, reject) => {
    const s = createServer();
    s.on("error", reject);
    s.listen(0, "127.0.0.1", () => {
      const { port } = s.address();
      s.close(() => resolve(port));
    });
  });
}

async function startDb(dir) {
  const port = await freePort();
  const child = spawn(process.execPath, ["scripts/devDb.mjs"], {
    stdio: "ignore",
    env: { ...process.env, DEV_DB_PORT: String(port), DEV_DB_DIR: dir },
  });
  const until = Date.now() + 30000;
  while (Date.now() < until) {
    if (await portOpen(port)) return { child, port };
    await new Promise((r) => setTimeout(r, 200));
  }
  child.kill();
  return null;
}

function stopDb({ child }) {
  return new Promise((resolve) => {
    if (child.exitCode !== null) return resolve();
    child.on("close", resolve);
    child.kill();
  });
}

const soloRun = /^[^,]+$/.test(process.argv[process.argv.indexOf("--only") + 1] ?? "") && process.argv.includes("--only");

function report(results, { name, what, code, out, ms }, pad) {
  const ok = code === 0;
  results.push({ name, ok });
  console.log(`  ${ok ? GREEN + "pass" : RED + "FAIL"}${OFF}  ${name.padEnd(pad)} ${DIM}${what}${ms ? ` · ${(ms / 1000).toFixed(0)}s` : ""}${OFF}`);
  // Asked for one suite by name: show all of it, since that is somebody at work on it.
  if (soloRun) return console.log(out);
  if (ok) return;
  const lines = out.split("\n").filter((l) => /FAIL|ERROR|Error/.test(l));
  console.log((lines.length ? lines : out.split("\n").slice(-6)).slice(0, 6).map((l) => "        " + l).join("\n"));
}

async function main() {
  const withDb = process.argv.includes("--db");
  const onlyAt = process.argv.indexOf("--only");
  const only = onlyAt > 0 ? new Set(process.argv[onlyAt + 1].split(",")) : null;
  const wanted = ([name]) => !only || only.has(name);
  const results = [];

  const logic = LOGIC.filter(wanted);
  if (logic.length) {
    console.log(`\n${DIM}Logic checks — no database needed${OFF}`);
    await pool(logic, LOGIC_AT_ONCE, async ([name, what]) => {
      report(results, { name, what, ...(await run([TSX, `scripts/${name}.ts`])) }, 26);
    });
  }

  const flows = withDb || only ? DB.filter(wanted) : [];
  if (flows.length) {
    console.log(`\n${DIM}Database flows — a fresh database for each, ${DB_AT_ONCE} at a time${OFF}`);
    const root = mkdtempSync(join(tmpdir(), "compass-checks-"));
    try {
      // The tables are created once and that empty database copied for each flow.
      const template = join(root, "template");
      const seed = await startDb(template);
      if (!seed) throw new Error("a throwaway database did not start");
      const url = `postgresql://postgres:postgres@127.0.0.1:${seed.port}/postgres`;
      const push = await run([PRISMA, "db", "push", "--skip-generate"], { POSTGRES_PRISMA_URL: url, POSTGRES_URL_NON_POOLING: url, DATABASE_URL: url });
      await stopDb(seed);
      if (push.code !== 0) {
        console.log(`  ${RED}FAIL${OFF}  could not create the tables\n${push.out.split("\n").slice(-6).join("\n")}`);
        process.exitCode = 1;
        return;
      }

      await pool(flows, DB_AT_ONCE, async ([name, what]) => {
        const dir = join(root, name);
        cpSync(template, dir, { recursive: true });
        // On a machine that is busy with something else a database can be slow
        // enough to miss the deadline. One more go, and if that fails it is this
        // suite's failure rather than the end of the whole run.
        const db = (await startDb(dir)) ?? (await startDb(dir));
        if (!db) return report(results, { name, what, code: 1, out: "ERROR its throwaway database did not start" }, 30);
        const ran = await run([TSX, `scripts/${name}.ts`], { DEV_DB_PORT: String(db.port) });
        await stopDb(db);
        report(results, { name, what, ...ran }, 30);
      });
    } finally {
      // Only ever the folder made a few lines up.
      rmSync(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 300 });
    }
  }

  const failed = results.filter((r) => !r.ok);
  console.log(
    failed.length
      ? `\n${RED}${failed.length} of ${results.length} suites failed:${OFF} ${failed.map((r) => r.name).join(", ")}\n`
      : `\n${GREEN}All ${results.length} suites passed.${OFF}${withDb || only ? "" : `  ${DIM}(add --db for the database flows)${OFF}`}\n`
  );
  process.exitCode = failed.length ? 1 : 0;
}

main().catch((e) => {
  console.error(`${RED}${e instanceof Error ? e.message : e}${OFF}`);
  process.exitCode = 1;
});
