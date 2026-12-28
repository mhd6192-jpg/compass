/**
 * What a list of entrants turns into, before anything is saved.
 *
 * Every format reads the entry list by position: first against second, the first
 * half on one side, the first four on court. So moving two names in the list IS
 * changing the draw, and the setup form can offer exactly that — provided it can
 * show the result, which is what this works out, from the same generators the
 * seeder uses.
 */
import { generateAmericano, playersPerRound } from "./americano";
import type { TournamentFormat } from "./formats";
import { openingLadder } from "./kingCourt";
import { pairByRank } from "./mexicano";
import { generateMixedTeamAmericano } from "./mixedTeamAmericano";
import { openingRound as mixedOpeningRound } from "./mixedMexicano";
import { generateMixicano, mixicanoGroupName } from "./mixicano";
import { generateRoundRobin } from "./roundRobin";
import { generateSkeleton } from "./skeleton";
import { generateTeamAmericano, teamName } from "./teamAmericano";
import { splitGroups } from "./twoGroup";
import { OPENING_INDICES } from "./winnerCourt";
import { formatSpec, validateField } from "./formats";

export interface OpeningMatch {
  label: string;
  /** Positions in the entry list: one a side, or two where pairs are drawn. */
  sides: [number[], number[]];
}

export interface OpeningGroup {
  label: string;
  members: number[];
}

export interface OpeningDraw {
  matches: OpeningMatch[];
  /** For the groups format: who is in which. Its matches follow from that. */
  groups: OpeningGroup[];
  /** Where the list is entered in halves: the teams or groups those halves make. */
  halves: OpeningGroup[];
  /** Entered, and not in the first matches. */
  waiting: number[];
  waitingLabel: string;
}

const EMPTY: OpeningDraw = { matches: [], groups: [], halves: [], waiting: [], waitingLabel: "" };

/** Which stretch of the list is which side, for the formats entered in halves. */
function halvesOf(format: TournamentFormat, count: number): OpeningGroup[] {
  if (!formatSpec(format).twoGroupEntry) return [];
  const run = (from: number, to: number) => Array.from({ length: to - from }, (_, i) => from + i);
  const half = count / 2;
  if (format === "mixed-team-americano") {
    // Partners come one from each half of the same team, so all four matter.
    const quarter = count / 4;
    return [0, 1, 2, 3].map((q) => ({
      label: `${teamName(q < 2 ? 1 : 2)}, half ${(q % 2) + 1}`,
      members: run(q * quarter, (q + 1) * quarter),
    }));
  }
  const name = format === "team-americano" ? teamName : mixicanoGroupName;
  return [
    { label: name(1), members: run(0, half) },
    { label: name(2), members: run(half, count) },
  ];
}

export function openingDraw(format: TournamentFormat, count: number): OpeningDraw {
  if (count < 2 || validateField(format, count)) return EMPTY;

  if (format === "two-group") {
    const [a, b] = splitGroups(count);
    return { ...EMPTY, groups: [{ label: "Group A", members: a }, { label: "Group B", members: b }] };
  }

  const pairs = (rows: Array<{ team1: number[]; team2: number[] }>, name = (i: number) => `Match ${i + 1}`): OpeningMatch[] =>
    rows.map((r, i) => ({ label: name(i), sides: [[...r.team1], [...r.team2]] }));

  let matches: OpeningMatch[];
  let waitingLabel = "Sitting out the first round";
  switch (format) {
    case "compass": {
      const ids = Array.from({ length: count }, (_, i) => String(i));
      matches = generateSkeleton(ids)
        .filter((n) => n.initialPlayerSeeds)
        .map((n, i) => ({ label: `Match ${i + 1}`, sides: [[n.initialPlayerSeeds![0]], [n.initialPlayerSeeds![1]]] }));
      break;
    }
    case "round-robin": {
      // The court queue takes the first match whose entrants are both free.
      const out: number[] = [];
      matches = [];
      for (const n of generateRoundRobin(count)) {
        const [a, b] = n.initialPlayerSeeds!;
        if (out.includes(a) || out.includes(b)) continue;
        out.push(a, b);
        matches.push({ label: `Match ${matches.length + 1}`, sides: [[a], [b]] });
      }
      waitingLabel = "Waiting for the first matches to finish";
      break;
    }
    case "king-court":
      matches = pairs(openingLadder(count), (i) => (i === 0 ? "King court" : `Court ${i + 1} of the ladder`));
      break;
    case "winner-court":
      matches = pairs([OPENING_INDICES], () => "First on court");
      waitingLabel = "In the queue, in this order";
      break;
    case "mexicano":
      matches = pairs(pairByRank(playersPerRound(count)));
      break;
    case "mixed-mexicano":
      matches = pairs(mixedOpeningRound(count));
      break;
    case "team-americano":
      matches = pairs(generateTeamAmericano(count, 1).filter((m) => m.round === 1));
      break;
    case "mixicano":
      matches = pairs(generateMixicano(count, 1).filter((m) => m.round === 1));
      break;
    case "mixed-team-americano":
      matches = pairs(generateMixedTeamAmericano(count, 1).filter((m) => m.round === 1));
      break;
    default:
      matches = pairs(generateAmericano(count, 1).matches.filter((m) => m.round === 1));
  }

  const on = new Set(matches.flatMap((m) => m.sides.flat()));
  return { matches, groups: [], halves: halvesOf(format, count), waiting: Array.from({ length: count }, (_, i) => i).filter((i) => !on.has(i)), waitingLabel };
}

/** The list with two entries changed over. */
export function tradeEntries<T>(list: T[], a: number, b: number): T[] {
  const out = [...list];
  [out[a], out[b]] = [out[b], out[a]];
  return out;
}
