// Typing a score in on the coach's phone.
//
// What the boxes start with has to be what is on the board, and what is sent has
// to come out of the scoring engine as exactly what was typed. No database.
//
//   npx tsx scripts/checkScoreEntry.ts
import { computeMatchState, toDTO, type ScoringConfig } from "../src/lib/scoring/engine";
import { asPlayedSoFar, ceilingFor, raceProblem, rowsFrom, wentToTiebreak, withScore } from "../src/lib/scoring/scoreEntry";
import { synthPoints } from "../src/lib/scoring/synth";
import type { MatchDTO } from "../src/lib/types";

let failures = 0;
function check(name: string, cond: boolean, extra = "") {
  console.log(`${cond ? "PASS" : "FAIL"}  ${name}${extra ? ` — ${extra}` : ""}`);
  if (!cond) failures++;
}

const sets: ScoringConfig = { bestOfSets: 3, tiebreakMode: "standard" };
const breaker: ScoringConfig = { bestOfSets: 3, tiebreakMode: "match-tiebreak" };
const race: ScoringConfig = { bestOfSets: 1, tiebreakMode: "race-to-16", raceTarget: 16 };
const total: ScoringConfig = { bestOfSets: 1, tiebreakMode: "race-to-9" };

type Input = Parameters<typeof synthPoints>[0];
const board = (input: Input, cfg: ScoringConfig) =>
  ({ state: toDTO(computeMatchState(synthPoints(input, cfg).slots, cfg), cfg) }) as Pick<MatchDTO, "state">;
const text = (rows: Array<{ a: number; b: number; tb?: number }>) =>
  rows.map((r) => `${r.a}-${r.b}${r.tb === undefined ? "" : `(${r.tb})`}`).join(" ");
/** Read the board into the boxes, send it back, and read it again. */
const roundTrip = (input: Input, cfg: ScoringConfig) => {
  const first = rowsFrom(board(input, cfg));
  return [text(first), text(rowsFrom(board(asPlayedSoFar(cfg, first), cfg)))];
};

for (const [name, input, cfg, want] of [
  ["a set and a bit", { completedSets: [{ a: 6, b: 4 }], currentSetGames: [2, 3] }, sets, "6-4 2-3"],
  ["one set done, the next not begun", { completedSets: [{ a: 4, b: 6 }] }, sets, "4-6"],
  ["the first set under way", { completedSets: [], currentSetGames: [5, 5] }, sets, "5-5"],
  ["a tiebreak set", { completedSets: [{ a: 7, b: 6, tb: 5 }], currentSetGames: [1, 0] }, sets, "7-6(5) 1-0"],
] as Array<[string, Input, ScoringConfig, string]>) {
  const [first, again] = roundTrip(input, cfg);
  check(`${name}: the boxes show the board`, first === want, first);
  check("...and saving without touching them changes nothing", again === want, again);
}

const done = rowsFrom(board({ completedSets: [{ a: 6, b: 4 }, { a: 3, b: 6 }, { a: 10, b: 8 }] }, breaker));
check("a deciding match tiebreak is edited as its own score", text(done) === "6-4 3-6 10-8", text(done));
check("...and may go past a set's length", ceilingFor(breaker as never, done, 2) >= 12);
check("a finished race shows what each side reached", text(rowsFrom(board({ completedSets: [{ a: 16, b: 9 }] }, race))) === "16-9");
check("a match nobody has scored starts at nothing", text(rowsFrom({ state: toDTO(computeMatchState([], sets), sets) } as never)) === "0-0");

check("7-6 asks for the tiebreak", wentToTiebreak(sets as never, { a: 6, b: 7 }));
check("7-5 does not", !wentToTiebreak(sets as never, { a: 7, b: 5 }));
check("an advantage set never does", !wentToTiebreak({ ...sets, tiebreakMode: "advantage" } as never, { a: 7, b: 6 }));

// The sheet's own verdict on a race must be the engine's.
for (const [label, cfg] of [["first to 16", race], ["first to 16 by two", { ...race, raceWinBy: 2 }], ["points total", total]] as Array<[string, ScoringConfig]>) {
  const wrong: string[] = [];
  for (let a = 0; a <= 20; a++) {
    for (let b = 0; b <= 20; b++) {
      if (a + b === 0) continue;
      let ends = false;
      try {
        ends = synthPoints({ completedSets: [{ a, b }] }, cfg).matchWinnerSlot !== null;
      } catch {
        ends = false;
      }
      if ((raceProblem(cfg as never, { a, b }) === null) !== ends) wrong.push(`${a}-${b}`);
    }
  }
  check(`${label}: the sheet allows exactly the scores the engine can reach`, wrong.length === 0, wrong.slice(0, 6).join(" "));
}

// Typing one number may fill in the other, and must never make a result
// impossible to put in.
for (const [label, cfg] of [["first to 16", race], ["first to 16 by two", { ...race, raceWinBy: 2 }], ["points total", total]] as Array<[string, ScoringConfig]>) {
  const stuck: string[] = [];
  let results = 0;
  for (let a = 0; a <= 20; a++) {
    for (let b = 0; b <= 20; b++) {
      if (raceProblem(cfg as never, { a, b }) !== null) continue;
      results++;
      for (const order of [["a", "b"], ["b", "a"]] as const) {
        let rows: ReturnType<typeof rowsFrom> = [{ a: 0, b: 0 }];
        for (const side of order) rows = withScore(cfg as never, rows, 0, side, side === "a" ? a : b);
        if (rows[0].a !== a || rows[0].b !== b) stuck.push(`${a}-${b} (${order[0]} first) became ${text(rows)}`);
      }
    }
  }
  check(`${label}: all ${results} results can be typed, either side first`, results > 0 && stuck.length === 0, stuck.slice(0, 4).join("; "));
}
check("when every point is played, one score gives the other", text(withScore(total as never, [{ a: 0, b: 0 }], 0, "a", 10)) === "10-6", text(withScore(total as never, [{ a: 0, b: 0 }], 0, "a", 10)));
check("in a race to 16 it does not", text(withScore(race as never, [{ a: 0, b: 0 }], 0, "a", 16)) === "16-0");
check("a set cannot be typed past its length", withScore(sets as never, [{ a: 0, b: 0 }], 0, "a", 66)[0].a <= 7);

console.log(failures ? `\n${failures} CHECK(S) FAILED` : "\nALL CHECKS PASSED");
process.exitCode = failures ? 1 : 0;
