import { participantIds, type MatchDTO } from "../types";

/**
 * Swapping the match a court is about to play — or is playing by mistake.
 *
 * Someone is always late, or has just come off a three-setter and wants ten
 * minutes. The coach needs to pull a different match forward without going to
 * find the organiser — but only to a match that can actually be played right
 * now, or they will send two teams to two courts at once.
 *
 * And sometimes the club sends four people out who are not the four the queue
 * called, and the coach scores them against the names on the console. That
 * match has points on it, so it can still be changed, but only through a
 * confirmation that says the score is about to be wiped (see `isPartScored`).
 *
 * The eligibility rule here deliberately mirrors the conflict check in
 * `manualAssignCourt`, so the list a coach sees is exactly the set of moves the
 * server will accept. Anything looser and they get an error after choosing.
 */

/** Anything not yet finished can be changed; a scored one needs confirming first. */
export function canSwapOut(match: MatchDTO | null | undefined): boolean {
  if (!match) return false;
  return match.status !== "completed";
}

/**
 * Points have been scored on it. Changing it then wipes that score — the match
 * goes back in the queue at 0–0 — so the sheet asks before it sends anything.
 */
export function isPartScored(match: MatchDTO | null | undefined): boolean {
  return !!match && match.status !== "completed" && (match.state.totalPoints > 0 || match.status === "in_progress");
}

/** Where a candidate is sitting now, for the coach to read before choosing. */
export function candidateLocation(match: MatchDTO): string | null {
  if (match.courtId == null) return null;
  return match.courtSlot === "current" ? `On court ${match.courtId}` : `Queued on court ${match.courtId}`;
}

/** Out on a court: at the front of one, or already being played wherever it sits. */
function isOutOnCourt(m: MatchDTO): boolean {
  if (m.status === "completed" || m.courtId == null) return false;
  return m.courtSlot === "current" || m.status === "in_progress";
}

/**
 * Matches that could take `outgoing`'s place on court right now.
 *
 * Excluded: the match itself, anything finished or already part-scored, any
 * match whose players aren't decided yet (a bracket slot still waiting on a
 * result), and any match where a team is out on a different court. Moving
 * `outgoing` frees its own players, so it never blocks a candidate — and
 * neither does the candidate's own current slot, since it is the thing being
 * moved.
 *
 * A team only QUEUED behind another court's match does not block: they are not
 * on that court yet. The server sends that queued match back to the open queue
 * as part of the move — `unqueuedBy` lists them so the sheet can say so.
 */
export function eligibleReplacements(matches: MatchDTO[], outgoing: MatchDTO): MatchDTO[] {
  return matches.filter((cand) => {
    if (cand.id === outgoing.id) return false;
    if (cand.status === "completed" || cand.status === "in_progress") return false;
    if (!cand.player1 || !cand.player2) return false; // the draw hasn't decided who plays this yet
    if (cand.state.totalPoints > 0) return false; // part-scored somewhere — don't move it
    // An americano round that has not been let out yet is not a legal
    // substitute: pulling one forward would jump the rotation.
    if (cand.status === "pending") return false;

    const wanted = participantIds(cand);
    const clash = matches.some((m) => {
      if (m.id === cand.id || m.id === outgoing.id) return false; // both are moving
      if (!isOutOnCourt(m)) return false;
      return participantIds(m).some((pid) => wanted.includes(pid));
    });
    return !clash;
  });
}

/**
 * The queued matches that putting `cand` on court would send back to the open
 * queue, because one of its teams is waiting in them. Same rule as the server.
 */
export function unqueuedBy(matches: MatchDTO[], outgoing: MatchDTO, cand: MatchDTO): MatchDTO[] {
  const wanted = participantIds(cand);
  return matches.filter((m) => {
    if (m.id === cand.id || m.id === outgoing.id) return false;
    if (m.status === "completed" || m.courtSlot !== "next") return false;
    return participantIds(m).some((pid) => wanted.includes(pid));
  });
}
