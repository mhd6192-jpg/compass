/**
 * Keeping results when the type of draw is changed part-way through.
 *
 * Changing a round robin into two groups, or adding a name, throws away the
 * fixtures and draws new ones. The matches already played still happened, and
 * where the same two entrants meet again in the new groups there is no reason to
 * play it twice — so those results, and any match still on court, come across.
 *
 * Only groups can take them. In a knockout a result decides who plays next, and
 * in a rotating format the pairs themselves are different, so there the night
 * starts again and the results so far are kept in the history instead.
 *
 * No database here: the control room uses the same functions to say how many
 * results will come across before anybody presses the button.
 */
import { generateRoundRobin } from "./roundRobin";
import { generateTwoGroup } from "./twoGroup";
import type { TournamentFormat } from "./formats";

/** A result on its way to the new draw, by name, because the ids do not survive. */
export interface CarriedMatch {
  side1: string;
  side2: string;
  /** Null for a match still being played. */
  winner: 1 | 2 | null;
  forcedEnd: boolean;
  forcedEndReason: string | null;
  startedAt: Date | null;
  completedAt: Date | null;
  courtId: number | null;
  points: Array<{ slot: number; createdAt: Date }>;
}

const nameKey = (name: string) => name.normalize("NFKC").trim().replace(/\s+/g, " ").toLocaleLowerCase();

/** Two names as one key, whichever way round they are written. */
export function meetingKey(a: string, b: string): string {
  return [nameKey(a), nameKey(b)].sort().join("\n");
}

/** Formats whose groups can take a result from the draw before. */
export function takesResults(format: string | undefined): boolean {
  return format === "round-robin" || format === "two-group";
}

/** Every group meeting a draw of these entrants would hold. */
export function groupMeetings(format: TournamentFormat | string, names: string[]): Set<string> {
  if (!takesResults(format)) return new Set();
  const nodes = format === "two-group" ? generateTwoGroup(names.length) : generateRoundRobin(names.length);
  return new Set(
    nodes
      .filter((n) => n.initialPlayerSeeds)
      .map((n) => meetingKey(names[n.initialPlayerSeeds![0]], names[n.initialPlayerSeeds![1]]))
  );
}

/** Of the meetings already played, how many the new draw would keep. */
export function countCarried(
  played: Array<{ side1: string; side2: string }>,
  format: TournamentFormat | string,
  names: string[]
): number {
  const meetings = groupMeetings(format, names);
  return new Set(played.map((p) => meetingKey(p.side1, p.side2)).filter((k) => meetings.has(k))).size;
}
