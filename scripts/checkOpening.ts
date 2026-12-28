// The draw the setup form shows is the draw Start makes.
//
// The preview can be rearranged by hand, so it is no longer only a picture: an
// organiser who drags "1 v 3" into place expects 1 v 3 on court. No database —
// the shapes are compared with what each generator hands the seeder.
//
//   npx tsx scripts/checkOpening.ts
import { FORMAT_IDS, validateField } from "../src/lib/bracket/formats";
import { openingDraw, tradeEntries } from "../src/lib/bracket/opening";
import { generateRoundRobin } from "../src/lib/bracket/roundRobin";
import { countCarried } from "../src/lib/bracket/carry";

let failures = 0;
function check(name: string, cond: boolean, extra = "") {
  console.log(`${cond ? "PASS" : "FAIL"}  ${name}${extra ? ` — ${extra}` : ""}`);
  if (!cond) failures++;
}

for (const format of FORMAT_IDS) {
  let bad = "";
  let tried = 0;
  for (let n = 2; n <= 24; n++) {
    const d = openingDraw(format, n);
    const everyone = [...d.matches.flatMap((m) => m.sides.flat()), ...d.groups.flatMap((g) => g.members), ...d.waiting];
    if (validateField(format, n)) {
      if (everyone.length) bad = `${n} is not a legal field but something is shown`;
      continue;
    }
    tried++;
    if (everyone.length !== n || new Set(everyone).size !== n) bad = `${n} entrants, ${new Set(everyone).size} shown`;
    if (d.matches.some((m) => m.sides[0].length !== m.sides[1].length)) bad = `${n}: uneven sides`;
    if (d.halves.length) {
      const placed = d.halves.flatMap((h) => h.members);
      if (placed.length !== n || new Set(placed).size !== n) bad = `${n}: the halves leave somebody out`;
      if (new Set(d.halves.map((h) => h.members.length)).size !== 1) bad = `${n}: uneven halves`;
    }
  }
  check(`${format}: everybody entered is shown exactly once`, !bad && tried > 0, bad || `${tried} sizes`);
}

const sideOf = (format: "team-americano" | "mixicano" | "mixed-team-americano", i: number) =>
  openingDraw(format, 8).halves.findIndex((h) => h.members.includes(i));
check(
  "team-mates in the first matches are shown in the same team",
  openingDraw("team-americano", 8).matches.every((m) => m.sides.every(([a, b]) => sideOf("team-americano", a) === sideOf("team-americano", b)))
);
check(
  "...a mixicano pair is one from each group",
  openingDraw("mixicano", 8).matches.every((m) => m.sides.every(([a, b]) => sideOf("mixicano", a) !== sideOf("mixicano", b)))
);
check(
  "...and a mixed team pair is one from each half of one team",
  openingDraw("mixed-team-americano", 8).matches.every((m) =>
    m.sides.every(([a, b]) => {
      const [x, y] = [sideOf("mixed-team-americano", a), sideOf("mixed-team-americano", b)];
      return x !== y && Math.floor(x / 2) === Math.floor(y / 2);
    })
  )
);

const before = openingDraw("round-robin", 4).matches.map((m) => m.sides.flat());
const list = ["1", "2", "3", "4"];
const say = (names: string[]) => before.map(([a, b]) => `${names[a]}v${names[b]}`).join(" ");
check("a group of four opens 1 v 2 and 3 v 4", say(list) === "1v2 3v4", say(list));
check("...and trading 2 with 3 makes it 1 v 3 and 2 v 4", say(tradeEntries(list, 1, 2)) === "1v3 2v4", say(tradeEntries(list, 1, 2)));
check("...with every meeting still in the group", generateRoundRobin(4).length === 6);
check("trading leaves the list it was given alone", list.join("") === "1234");
check("every result stays when a group only grows", countCarried([{ side1: "A", side2: "B" }, { side1: "C", side2: "a" }], "round-robin", ["A", "B", "C", "D", "E"]) === 2);
check("none do in a bracket or a rotation", countCarried([{ side1: "A", side2: "B" }], "americano", ["A", "B", "C", "D"]) === 0);

console.log(failures ? `\n${failures} CHECK(S) FAILED` : "\nALL CHECKS PASSED");
process.exitCode = failures ? 1 : 0;
