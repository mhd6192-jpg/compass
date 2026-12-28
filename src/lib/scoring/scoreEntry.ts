/**
 * A score typed in rather than tapped out.
 *
 * What the boxes start with, how high each may go, and whether what is in them
 * can be a result. Kept out of the screen so it can be checked without one.
 */
import { gamesPerSetOf, isPointsRace, raceTargetOf, raceTotalPoints, raceWinByOf, type MatchDTO, type MatchStateDTO } from "../types";
import { isMatchTiebreakDecider, rowCeiling, validateCompletedSet, type ScoreInput } from "./synth";

export interface ScoreRow {
  a: number;
  b: number;
  /** The loser's points in a set that went to a tiebreak. */
  tb?: number;
}

type Rules = MatchStateDTO["config"];

/** The sets already played, as rows to edit. A match that has none starts with one empty row. */
export function rowsFrom(match: Pick<MatchDTO, "state">): ScoreRow[] {
  const st = match.state;
  const race = isPointsRace(st.config.tiebreakMode);
  const rows = st.completedSets.map((s): ScoreRow => {
    // A deciding match tiebreak IS its breaker; an ordinary 7-6 has one beside it.
    if (s.tiebreak && s.games[0] + s.games[1] === 1) return { a: s.tiebreak[0], b: s.tiebreak[1] };
    return { a: s.games[0], b: s.games[1], ...(s.tiebreak ? { tb: Math.min(...s.tiebreak) } : {}) };
  });
  if (race) {
    if (rows.length) return rows.slice(0, 1);
    return [{ a: st.currentGame?.points[0] ?? 0, b: st.currentGame?.points[1] ?? 0 }];
  }
  // The set being played, so that the score on the board is what is in the boxes.
  const now = st.currentSet?.games ?? [0, 0];
  if (rows.length === 0 || now[0] + now[1] > 0) rows.push({ a: now[0], b: now[1] });
  return rows;
}

/**
 * The rows as the server wants them when the match is going on afterwards.
 *
 * The last row is either a set that has been won or the one being played, and
 * which of the two follows from the numbers, so nobody is asked.
 */
export function asPlayedSoFar(rules: Rules, rows: ScoreRow[]): ScoreInput {
  const last = rows[rows.length - 1];
  const before = rows.slice(0, -1);
  const won: [number, number] = [before.filter((r) => r.a > r.b).length, before.filter((r) => r.b > r.a).length];
  try {
    validateCompletedSet(last.a, last.b, isMatchTiebreakDecider(rules, won), rules.tiebreakMode === "advantage", gamesPerSetOf(rules));
    return { completedSets: rows };
  } catch {
    return { completedSets: before, currentSetGames: [last.a, last.b] };
  }
}

export function ceilingFor(rules: Rules, rows: ScoreRow[], index: number): number {
  if (!isPointsRace(rules.tiebreakMode)) return rowCeiling(rules, rows.slice(0, index), gamesPerSetOf(rules));
  if (rules.tiebreakMode !== "race-to-16") return raceTotalPoints(rules);
  // Win by two can run past the target; sudden death cannot.
  return raceWinByOf(rules) === 2 ? raceTargetOf(rules) + 12 : raceTargetOf(rules);
}

/**
 * One number changed, and what that says about the other.
 *
 * When every point of a race is played the two scores always add up to the same
 * total, so the second is known as soon as the first is in. It is filled in only
 * where nobody has typed something else there.
 */
export function withScore(rules: Rules, rows: ScoreRow[], index: number, side: "a" | "b" | "tb", value: number): ScoreRow[] {
  return rows.map((row, i) => {
    if (i !== index) return row;
    const max = side === "tb" ? 30 : ceilingFor(rules, rows, index);
    const next = { ...row, [side]: Math.max(0, Math.min(max, Math.trunc(value) || 0)) };
    if (side === "tb" || !isPointsRace(rules.tiebreakMode) || rules.tiebreakMode === "race-to-16") return next;
    // Level at the end, one more point decides it, and the total is one higher.
    if (raceProblem(rules, next) === null) return next;
    const other = side === "a" ? "b" : "a";
    const total = raceTotalPoints(rules);
    const untouched = row[other] === 0 || row.a + row.b === total;
    return untouched && next[side] <= total ? { ...next, [other]: total - next[side] } : next;
  });
}

/** Whether this set was decided by a tiebreak whose score has to be asked for. */
export function wentToTiebreak(rules: Rules, row: ScoreRow): boolean {
  const n = gamesPerSetOf(rules);
  return !isPointsRace(rules.tiebreakMode) && rules.tiebreakMode !== "advantage" && Math.max(row.a, row.b) === n + 1 && Math.min(row.a, row.b) === n;
}

/** Why a race cannot have ended on this score, or null when it can. */
export function raceProblem(rules: Rules, row: ScoreRow): string | null {
  const [hi, lo] = [Math.max(row.a, row.b), Math.min(row.a, row.b)];
  const target = raceTargetOf(rules);
  if (rules.tiebreakMode === "race-to-16") {
    if (raceWinByOf(rules) === 2) {
      return hi >= target && hi - lo >= 2 && (hi === target || hi - lo === 2)
        ? null
        : `The winner needs ${target} and to be two ahead. Past ${target} it stops as soon as somebody leads by two.`;
    }
    return hi === target && lo < target ? null : `The winner needs exactly ${target}.`;
  }
  const total = raceTotalPoints(rules);
  return (hi + lo === total && hi !== lo) || (hi + lo === total + 1 && hi - lo === 1)
    ? null
    : `The two scores should add up to ${total}, for example ${target}–${total - target}. They add up to ${hi + lo}.`;
}
