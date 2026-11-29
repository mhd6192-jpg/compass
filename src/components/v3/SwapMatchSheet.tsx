"use client";

import { useState } from "react";
import { motion } from "framer-motion";
import BracketBadge from "@/components/shared/BracketBadge";
import { candidateLocation, eligibleReplacements, isPartScored, unqueuedBy } from "@/lib/v3/swap";
import { scoreLine } from "@/lib/v3/venue";
import { entrantWord, type MatchDTO } from "@/lib/types";

/**
 * The court's "change the match" sheet: someone isn't here, or the wrong four
 * are on court.
 *
 * Shows only matches that can genuinely start on this court right now, so a
 * coach tapping in a hurry cannot double-book an entrant onto two courts. The
 * ones that aren't available are still worth showing — a coach who can't find
 * the match they expected will otherwise assume the app is broken — so they sit
 * underneath, greyed, with the reason.
 *
 * Both reasons name the entrant, so both have to use the word this event uses:
 * "a team is on another court" is wrong in front of a singles draw.
 *
 * When the match being replaced already has points on it, choosing is two
 * taps, not one: the second says out loud that the score is about to be wiped.
 * That is the whole reason a scored court could not be changed before, and it
 * is still the thing most worth getting right — but refusing outright left the
 * club with no way out of a wrongly scored match except editing the database.
 */
export default function SwapMatchSheet({
  courtId,
  outgoing,
  matches,
  busy,
  retrying = false,
  format,
  discipline,
  onPick,
  onClose,
}: {
  courtId: number;
  outgoing: MatchDTO;
  matches: MatchDTO[];
  busy: boolean;
  format?: string;
  /** Singles or doubles — decides what the blocked reasons call an entrant. */
  discipline?: string;
  retrying?: boolean;
  /** `resetScore` is true only once the person has confirmed wiping the score. */
  onPick: (matchId: string, resetScore: boolean) => void;
  onClose: () => void;
}) {
  const [picked, setPicked] = useState<string | null>(null);
  const [confirming, setConfirming] = useState<MatchDTO | null>(null);
  const entrant = entrantWord(format, discipline);
  const options = eligibleReplacements(matches, outgoing);
  const scored = isPartScored(outgoing);
  const score = scoreLine(outgoing);
  const scoreText = `${score.a}–${score.b}`;
  const outgoingName = `${outgoing.player1?.name ?? "TBD"} vs ${outgoing.player2?.name ?? "TBD"}`;

  const blocked = matches.filter(
    (m) =>
      m.id !== outgoing.id &&
      m.status !== "completed" &&
      !options.some((o) => o.id === m.id) &&
      (m.player1 || m.player2 || m.status !== "pending")
  );

  function choose(m: MatchDTO) {
    if (scored) {
      setConfirming(m);
      return;
    }
    setPicked(m.id);
    onPick(m.id, false);
  }

  return (
    <div className="fixed inset-0 z-50 flex flex-col bg-court-bg/95 backdrop-blur-sm">
      <header className="shrink-0 flex items-center justify-between gap-3 px-4 py-4 border-b border-court-line">
        <div className="min-w-0">
          <h2 className="font-display uppercase font-bold text-lg">Change the match</h2>
          <p className="text-white/45 text-xs truncate">
            Court {courtId} · replacing {outgoingName}
            {scored ? ` (${scoreText})` : ""}
          </p>
        </div>
        <button
          onClick={onClose}
          disabled={busy}
          className="shrink-0 rounded-xl border border-court-line px-4 py-3.5 font-display uppercase text-xs text-white/70"
        >
          Cancel
        </button>
      </header>

      <div className="flex-1 min-h-0 overflow-y-auto px-4 py-4 flex flex-col gap-3">
        {scored && (
          <div className="rounded-2xl border border-gold/50 bg-gold/10 p-4">
            <p className="font-display uppercase text-gold text-sm">Already scored: {scoreText}</p>
            <p className="text-white/60 text-xs mt-1">
              Only change it if this is the wrong match. Its score is wiped, and {outgoingName} goes back in the
              queue to be played later from 0–0.
            </p>
          </div>
        )}

        {options.length === 0 && (
          <div className="rounded-2xl border border-court-line bg-court-panel p-6 text-center">
            <p className="font-display uppercase text-white/70">No other match can start here</p>
            <p className="text-white/40 text-xs mt-2">
              Every other match is either finished, already being played, or involves a {entrant} that is on another court.
            </p>
          </div>
        )}

        {options.map((m) => {
          const where = candidateLocation(m);
          const bumps = unqueuedBy(matches, outgoing, m);
          return (
            <motion.button
              key={m.id}
              whileTap={{ scale: 0.98 }}
              disabled={busy}
              onClick={() => choose(m)}
              className={`rounded-2xl border bg-court-panel p-4 text-left disabled:opacity-50 ${
                picked === m.id || confirming?.id === m.id ? "border-gold" : "border-court-line"
              }`}
            >
              <div className="flex items-center justify-between gap-2 mb-2">
                <BracketBadge bracket={m.bracket} roundName={m.roundName} size="sm" />
                {where && <span className="text-white/35 text-[11px] uppercase tracking-wider shrink-0">{where}</span>}
              </div>
              {picked === m.id && retrying && (
                <p className="font-display uppercase tracking-[0.2em] text-gold text-[11px] mb-1">Reconnecting…</p>
              )}
              <p className="font-display font-bold uppercase text-lg break-words leading-tight">
                {m.player1?.name ?? "TBD"}
              </p>
              <p className="text-gold/60 font-display uppercase text-xs my-0.5">vs</p>
              <p className="font-display font-bold uppercase text-lg break-words leading-tight">
                {m.player2?.name ?? "TBD"}
              </p>
              {bumps.map((b) => (
                <p key={b.id} className="text-white/40 text-[11px] mt-2">
                  Takes {b.player1?.name ?? "TBD"} v {b.player2?.name ?? "TBD"} out of court {b.courtId}&apos;s queue
                </p>
              ))}
            </motion.button>
          );
        })}

        {blocked.length > 0 && (
          <>
            <p className="font-display uppercase text-white/30 text-xs tracking-widest mt-3">Not available</p>
            {blocked.map((m) => (
              <div key={m.id} className="rounded-2xl border border-white/5 bg-white/[0.02] p-3 opacity-60">
                <p className="text-white/50 text-sm truncate">
                  {m.player1?.name ?? "TBD"} vs {m.player2?.name ?? "TBD"}
                </p>
                <p className="text-white/30 text-[11px] mt-1">
                  {m.status === "in_progress"
                    ? "Being played right now"
                    : !m.player1 || !m.player2
                      ? "Waiting on an earlier result"
                      : m.state.totalPoints > 0
                        ? "Already part-scored"
                        : m.status === "pending"
                          ? "Its round has not been let out yet"
                          : `A ${entrant} is on another court`}
                </p>
              </div>
            ))}
          </>
        )}
      </div>

      <footer className="shrink-0 px-4 py-3 border-t border-court-line">
        {confirming ? (
          <div className="flex flex-col gap-2">
            <p className="text-white/80 text-sm text-center">
              Wipe {scoreText} and start{" "}
              <span className="font-bold">
                {confirming.player1?.name ?? "TBD"} vs {confirming.player2?.name ?? "TBD"}
              </span>{" "}
              at 0–0?
            </p>
            {retrying && (
              <p className="font-display uppercase tracking-[0.2em] text-gold text-[11px] text-center">Reconnecting…</p>
            )}
            <div className="flex gap-2">
              <button
                onClick={() => setConfirming(null)}
                disabled={busy}
                className="flex-1 rounded-xl border border-court-line py-3.5 font-display uppercase text-xs text-white/70 disabled:opacity-50"
              >
                Back
              </button>
              <button
                onClick={() => {
                  setPicked(confirming.id);
                  onPick(confirming.id, true);
                }}
                disabled={busy}
                className="flex-[2] rounded-xl bg-gold text-court-bg py-3.5 font-display uppercase text-xs font-bold disabled:opacity-50"
              >
                Yes, start 0–0
              </button>
            </div>
          </div>
        ) : (
          <p className="text-white/35 text-xs text-center">
            The match you replace goes back in the queue, so no {entrant} loses their place. If the TV is live, it
            switches to the new match.
          </p>
        )}
      </footer>
    </div>
  );
}
