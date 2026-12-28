"use client";

import { useState } from "react";
import PinBar from "@/components/scorer/PinBar";
import { asPlayedSoFar, raceProblem, rowsFrom, wentToTiebreak, withScore, type ScoreRow } from "@/lib/scoring/scoreEntry";
import { clearMatch, pendingFor } from "@/lib/v3/outbox";
import { postWithRetry } from "@/lib/v3/retry";
import { isPointsRace, matchFormatLabel, raceTargetOf, type MatchDTO } from "@/lib/types";
import { usePinStore } from "@/store/usePinStore";
import { useV3Store } from "@/store/useV3Store";
import Sheet from "./Sheet";

/**
 * Typing a score in: a match nobody tapped, or a result that came out wrong.
 *
 * The console used to send the coach to the first version's scorer for this,
 * which then left them there, on a different app with a different list of
 * matches, in the middle of a match.
 */
export default function ScoreSheet({
  match,
  onClose,
  onSaved,
}: {
  match: MatchDTO;
  onClose: () => void;
  onSaved: () => void;
}) {
  const pin = usePinStore((s) => s.pin);
  const rules = match.state.config;
  const race = isPointsRace(rules.tiebreakMode);
  const finished = match.status === "completed";
  const [rows, setRows] = useState<ScoreRow[]>(() => rowsFrom(match));
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [pinInvalid, setPinInvalid] = useState(false);

  const names = [match.player1?.name ?? "TBD", match.player2?.name ?? "TBD"];
  const problem = race ? raceProblem(rules, rows[0]) : null;

  const put = (index: number, side: "a" | "b" | "tb", value: number) => {
    setError(null);
    setRows((all) => withScore(rules, all, index, side, value));
  };
  /** The score that wins a sudden-death race, so it is one tap and not sixteen. */
  const winning = rules.tiebreakMode === "race-to-16" ? raceTargetOf(rules) : null;

  async function save(finalize: boolean) {
    if (pendingFor(match.id) > 0) {
      setError("Some points have not been sent yet. Wait for the connection, then save the score.");
      return;
    }
    const played = rows.filter((r) => r.a + r.b > 0);
    if (played.length === 0) {
      setError("Put in the score of at least one set.");
      return;
    }
    setBusy(true);
    setError(null);
    const fail = (out: { kind: string; status?: number; error?: string }) => {
      setBusy(false);
      if (out.status === 401) setPinInvalid(true);
      setError(out.kind === "offline" ? "No connection, so the score has not been saved. Try again in a moment." : out.error ?? "That did not work.");
    };
    const typed = played.map((r) => (wentToTiebreak(rules, r) ? { ...r, tb: r.tb ?? 0 } : { a: r.a, b: r.b }));
    const out = await postWithRetry(`/api/matches/${match.id}/score`, {
      pin,
      finalize,
      // Changed where it stands. The match is not reopened, so nobody is called back to court.
      correct: finished,
      ...(finalize ? { completedSets: typed } : asPlayedSoFar(rules, typed)),
    });
    // The first attempt can land and only its answer get lost. The repeat is then
    // told the match is already finished, which is what was asked for.
    const landed = out.kind === "rejected" && finalize && /already completed/i.test(out.error);
    if (out.kind !== "ok" && !landed) return fail(out);
    clearMatch(match.id);
    useV3Store.getState().refresh();
    setBusy(false);
    onSaved();
  }

  return (
    <Sheet
      title={finished ? "Correct the result" : "Enter the score"}
      subtitle={matchFormatLabel(rules.bestOfSets, rules)}
      onClose={onClose}
      closeLabel="Cancel"
      busy={busy}
      footer={
        <div className="flex flex-col gap-2">
          {(error || problem) && <p role="alert" className={`text-sm ${error ? "text-live" : "text-gold"}`}>{error ?? problem}</p>}
          <div className="flex gap-2 items-stretch">
            {!race && !finished && (
              <button
                onClick={() => void save(false)}
                disabled={busy}
                className="flex-1 rounded-xl border border-gold/60 text-gold min-h-[3.25rem] px-3 font-display uppercase text-sm disabled:opacity-50"
              >
                Save and play on
              </button>
            )}
            <button
              onClick={() => void save(true)}
              disabled={busy || !!problem}
              className="flex-[1.4] rounded-xl bg-gold text-court-bg min-h-[3.25rem] px-3 font-display uppercase font-bold text-base disabled:opacity-50"
            >
              {busy ? "Saving…" : finished ? "Save the result" : "Finish the match"}
            </button>
          </div>
        </div>
      }
    >
      <PinBar invalid={pinInvalid} onDismissInvalid={() => setPinInvalid(false)} />
      {rows.map((row, i) => (
        <div key={i} className="rounded-2xl border border-court-line bg-court-panel p-3">
          <div className="flex items-center justify-between mb-2">
            <p className="font-display uppercase text-gold text-base font-semibold">{race ? "Points" : `Set ${i + 1}`}</p>
            {rows.length > 1 && (
              <button
                onClick={() => setRows((all) => all.filter((_, k) => k !== i))}
                className="text-white/80 text-sm underline underline-offset-4 min-h-[2.5rem] px-2"
              >
                Remove
              </button>
            )}
          </div>
          <div className="grid grid-cols-2 gap-3">
            {(["a", "b"] as const).map((side, s) => (
              <Stepper key={side} label={names[s]} value={row[side]} onChange={(v) => put(i, side, v)} winning={winning} />
            ))}
          </div>
          {wentToTiebreak(rules, row) && (
            <div className="mt-3 border-t border-court-line pt-3">
              <Stepper label="Tiebreak: points the loser got" value={row.tb ?? 0} onChange={(v) => put(i, "tb", v)} />
            </div>
          )}
        </div>
      ))}
      {!race && rows.length < rules.bestOfSets && (
        <button
          onClick={() => setRows((all) => [...all, { a: 0, b: 0 }])}
          className="rounded-xl border border-court-line min-h-[3rem] font-display uppercase text-sm text-white"
        >
          + Another set
        </button>
      )}
    </Sheet>
  );
}

/** A number to type, or to nudge. The box opens the phone's number pad with the old value selected. */
function Stepper({
  label,
  value,
  onChange,
  winning,
}: {
  label: string;
  value: number;
  onChange: (value: number) => void;
  winning?: number | null;
}) {
  const button = "w-14 h-14 shrink-0 rounded-xl border border-white/30 bg-court-panel2 text-3xl leading-none text-white active:bg-gold active:text-court-bg";
  return (
    <div className="flex flex-col items-center gap-2 min-w-0">
      <span className="font-display uppercase text-white text-sm text-center leading-tight line-clamp-2 break-words">{label}</span>
      <div className="flex items-center justify-center gap-1.5 w-full">
        <button className={button} onClick={() => onChange(value - 1)} aria-label={`${label}: one less`}>−</button>
        <input
          value={value}
          onChange={(e) => onChange(Number(e.target.value.replace(/\D/g, "")))}
          onFocus={(e) => e.target.select()}
          inputMode="numeric"
          aria-label={label}
          className="flex-1 min-w-0 w-full max-w-[5rem] h-14 rounded-xl border border-white/30 bg-court-bg text-center font-display font-bold tabular-nums text-4xl text-gold outline-none focus:border-gold"
        />
        <button className={button} onClick={() => onChange(value + 1)} aria-label={`${label}: one more`}>+</button>
      </div>
      {winning != null && (
        <button
          onClick={() => onChange(winning)}
          aria-pressed={value === winning}
          className={`w-full rounded-xl min-h-[2.75rem] font-display uppercase text-sm ${
            value === winning ? "bg-gold text-court-bg font-bold" : "border border-gold/60 text-gold"
          }`}
        >
          Won with {winning}
        </button>
      )}
    </div>
  );
}
