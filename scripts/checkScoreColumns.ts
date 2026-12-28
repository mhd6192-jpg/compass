// A score is a number under a word, and the word is right.
//
// The court TV used to show "1 0 6 3" beside a gold box and leave the room to
// work out which of them was games. Now each number has its name above it, which
// is only an improvement if the name is never wrong.
//
//   npx tsx scripts/checkScoreColumns.ts
import { computeMatchState, toDTO } from "../src/lib/scoring/engine";
import type { MatchDTO } from "../src/lib/types";
import { nowColumns, scoreColumns } from "../src/lib/v3/scoreColumns";

let failures = 0;
function check(name: string, got: string, want: string) {
  const ok = got === want;
  console.log(`${ok ? "PASS" : "FAIL"}  ${name} — ${got}${ok ? "" : `   (wanted ${want})`}`);
  if (!ok) failures++;
}

type Config = Parameters<typeof computeMatchState>[1];
const sets = (bestOfSets: number, more: Partial<Config> = {}) => ({ bestOfSets, tiebreakMode: "standard", ...more }) as Config;
const game = (slot: 1 | 2) => Array<1 | 2>(4).fill(slot);
const set = (slot: 1 | 2) => Array.from({ length: 6 }, () => game(slot)).flat();

function show(points: Array<1 | 2>, config: Config, of = scoreColumns): string {
  const state = toDTO(computeMatchState(points, config), config);
  const match = { state, status: state.matchWinnerSlot ? "completed" : "in_progress" } as unknown as MatchDTO;
  return of(match)
    .map((c) => `${c.label} ${c.values.join("-")}${c.small ? ` (${c.small.join("-")})` : ""}`)
    .join(" | ");
}

const bo3 = sets(3);
check("nothing played yet", show([], bo3), "Sets 0-0 | Games 0-0 | Points 0-0");
check("in the first set", show([...game(1), 1, 1, 2], bo3), "Sets 0-0 | Games 1-0 | Points 30-15");
check("in the second, the first is named", show([...set(1), ...game(2), 2], bo3), "Sets 1-0 | Set 1 6-0 | Games 0-1 | Points 0-15");
check("...and left out where there is no room", show([...set(1), ...game(2), 2], bo3, nowColumns), "Sets 1-0 | Games 0-1 | Points 0-15");
check("a finished match has no points left on it", show([...set(1), ...set(1)], bo3), "Sets 2-0 | Set 1 6-0 | Set 2 6-0");

const bo1 = sets(1);
check("one set: no sets column, there is only one", show([...game(1), 2], bo1), "Games 1-0 | Points 0-15");
check("...and its games are still called games at the end", show(set(2), bo1), "Games 0-6");
const level = Array.from({ length: 6 }, () => [...game(1), ...game(2)]).flat();
check("a tiebreak is called a tiebreak", show([...level, 1, 1, 2], bo1), "Games 6-6 | Tiebreak 2-1");
check("...and its score stays beside the set", show([...level, 1, 1, 1, 1, 1, 1, 1], bo1), "Games 7-6 (7-0)");

const fast = sets(3, { tiebreakMode: "match-tiebreak" } as Partial<Config>);
check("a deciding tiebreak has no games to show", show([...set(1), ...set(2), 1, 1, 2], fast, nowColumns), "Sets 1-1 | Tiebreak 2-1");
check("...and finishes as the points it was won by", show([...set(1), ...set(2), ...Array<1>(10).fill(1)], fast), "Sets 2-1 | Set 1 6-0 | Set 2 0-6 | Set 3 10-0");

const race = { bestOfSets: 1, tiebreakMode: "race-to-16", raceTarget: 5 } as Config;
check("a race is one number", show([1, 1, 2], race), "Points 2-1");
check("...at the end as well", show([1, 1, 2, 1, 1, 1], race), "Points 5-1");

console.log(failures ? `\n${failures} CHECK(S) FAILED` : "\nALL CHECKS PASSED");
process.exitCode = failures ? 1 : 0;
