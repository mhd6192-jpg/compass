import { isPointsRace, type TiebreakMode } from "../types";

export interface ScoringChoice {
  bestOfSets: number;
  tiebreakMode: TiebreakMode;
  raceTarget: number;
  serveEvery: number;
  raceWinBy: number;
  gamesPerSet: number;
  goldenPoint: boolean;
}

/**
 * The scoring rules a form sent, checked — or why they cannot be used.
 *
 * Shared by the two ways a draw is made, starting one and changing one, so a
 * scoring rule can never be legal in one and refused in the other.
 */
export function readScoring(body: Record<string, unknown>): { ok: true; scoring: ScoringChoice } | { ok: false; error: string } {
  const no = (error: string) => ({ ok: false as const, error });
  const tiebreakMode = body.tiebreakMode as TiebreakMode;
  if (!["standard", "match-tiebreak", "advantage", "race-to-9", "race-to-16"].includes(tiebreakMode)) {
    return no("Invalid tiebreak mode");
  }
  // Best-of must be ODD, or "best of" has no meaning: an even number of sets
  // can be split down the middle and the match has no winner. Seven and nine
  // are here because a club that asked for custom set lengths asks for long
  // matches next, and the engine's setsToWin handles any odd number already.
  const bestOf = Number(body.bestOfSets);
  if (!Number.isInteger(bestOf) || bestOf < 1 || bestOf > 9 || bestOf % 2 === 0) {
    return no("Best of must be an odd number from 1 to 9");
  }

  // The race knobs only mean anything for the points-race formats; for the
  // set-based formats they are stored as 0 ("not configured") so a later
  // switch of format can't inherit a stale target. The set length is the
  // mirror image: it means nothing to a race, so a race stores 0 for it.
  let raceTarget = 0;
  let serveEvery = 0;
  let raceWinBy = 0;
  let gamesPerSet = 0;
  let goldenPoint = false;
  if (isPointsRace(tiebreakMode)) {
    raceTarget = Number(body.raceTarget) || 0;
    serveEvery = Number(body.serveEvery) || 0;
    if (raceTarget !== 0 && (!Number.isInteger(raceTarget) || raceTarget < 4 || raceTarget > 99)) {
      return no("The race target must be a whole number between 4 and 99");
    }
    if (serveEvery !== 0 && (!Number.isInteger(serveEvery) || serveEvery < 1 || serveEvery > 10)) {
      return no("Serve change must be every 1 to 10 points");
    }
    // Win-by-two only means something for "first to N"; the points-total rule
    // already ends on a fixed total, so a margin requirement has nothing to bite on.
    raceWinBy = tiebreakMode === "race-to-16" && Number(body.raceWinBy) === 2 ? 2 : 0;
  } else {
    gamesPerSet = Number(body.gamesPerSet) || 0;
    if (gamesPerSet !== 0 && (!Number.isInteger(gamesPerSet) || gamesPerSet < 2 || gamesPerSet > 9)) {
      return no("A set must be first to between 2 and 9 games");
    }
    // No deuce. A race has no games in it, so it has no deuce to remove.
    goldenPoint = body.goldenPoint === true;
  }

  return {
    ok: true,
    scoring: {
      // A points race is one race, never a best-of-N. Allowing 3 or 5 here would
      // produce a hybrid the engine can't score sensibly (a points race for set 1,
      // then ordinary games for the rest), so pin it to a single set.
      bestOfSets: isPointsRace(tiebreakMode) ? 1 : bestOf,
      tiebreakMode,
      raceTarget,
      serveEvery,
      raceWinBy,
      gamesPerSet,
      goldenPoint,
    },
  };
}
