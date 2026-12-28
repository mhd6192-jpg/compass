import { isPointsRace, type MatchDTO } from "../types";

/**
 * A score as columns with names on them.
 *
 * "1·3 (30)" is a score to somebody who wrote the software. From the far side of
 * a court it has to be a number under a word: SETS, GAMES, POINTS. The court TV,
 * the wall board and the control room all draw from this, so a column cannot
 * mean one thing on one screen and something else on the next.
 */
export interface ScoreColumn {
  key: string;
  label: string;
  values: [string, string];
  /** The tiebreak score of a finished set, where it had one. */
  small?: [string, string];
  kind: "sets" | "past" | "games" | "points";
}

const pair = (v: readonly [number, number]): [string, string] => [String(v[0]), String(v[1])];

export function scoreColumns(match: MatchDTO): ScoreColumn[] {
  const st = match.state;
  const race = isPointsRace(st.config.tiebreakMode);
  const over = match.status === "completed";

  if (race) {
    // A finished race is stored as a one-game set with its score in the
    // tiebreak pair, so `games` there would report 16–9 as 1–0.
    const last = st.completedSets[0]?.tiebreak;
    return [{ key: "points", label: "Points", kind: "points", values: last ? pair(last) : st.currentGame?.display ?? ["0", "0"] }];
  }

  const columns: ScoreColumn[] = [];
  const several = st.config.bestOfSets > 1;
  if (several) columns.push({ key: "sets", label: "Sets", kind: "sets", values: pair(st.setsWon) });
  st.completedSets.forEach((s, i) => {
    // The deciding tiebreak is played to ten points and has no games in it.
    const decider = st.config.tiebreakMode === "match-tiebreak" && i === st.config.bestOfSets - 1 && s.tiebreak;
    columns.push({
      key: `set-${i + 1}`,
      label: several ? `Set ${i + 1}` : "Games",
      kind: over && !several ? "games" : "past",
      values: pair(decider ? s.tiebreak! : s.games),
      small: s.tiebreak && !decider ? pair(s.tiebreak) : undefined,
    });
  });
  if (over) return columns;

  if (st.currentSet && !st.isMatchTiebreakSet) {
    columns.push({ key: "games", label: "Games", kind: "games", values: pair(st.currentSet.games) });
  }
  if (st.currentGame) {
    columns.push({
      key: "points",
      label: st.currentGame.isTiebreak ? "Tiebreak" : "Points",
      kind: "points",
      values: st.currentGame.display,
    });
  }
  return columns;
}

/** Without the sets already played: for a screen with several courts on it. */
export function nowColumns(match: MatchDTO): ScoreColumn[] {
  const all = scoreColumns(match);
  return match.status === "completed" ? all : all.filter((c) => c.kind !== "past");
}
