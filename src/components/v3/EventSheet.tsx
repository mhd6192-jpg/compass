"use client";

import { useState } from "react";
import { formatMatchScoreLine } from "@/lib/scoring/format";
import { participantIds, type MatchDTO } from "@/lib/types";
import { useV3Store } from "@/store/useV3Store";
import ScoreSheet from "./ScoreSheet";
import Sheet, { SheetTabs } from "./Sheet";
import StandingsList from "./StandingsList";

type Tab = "table" | "next" | "results";

/**
 * The evening, from the side of a court: the table, what is next, what happened.
 *
 * A coach is asked "where are we?" after every match, and the answer was only on
 * a television in another room.
 */
export default function EventSheet({
  highlight,
  onClose,
}: {
  /** The match on this court. Its people are picked out in the table. */
  highlight?: MatchDTO | null;
  onClose: () => void;
}) {
  const snapshot = useV3Store((s) => s.snapshot)!;
  const [tab, setTab] = useState<Tab>("table");
  const [fixing, setFixing] = useState<MatchDTO | null>(null);
  const { matches, tournament } = snapshot;
  const mine = new Set(highlight ? participantIds(highlight) : []);

  const versus = (m: MatchDTO) => `${m.player1?.name ?? "TBD"} v ${m.player2?.name ?? "TBD"}`;
  const upcoming = matches
    .filter((m) => m.status !== "completed" && (m.player1 || m.player2))
    .sort((a, b) => {
      const rank = (m: MatchDTO) => (m.courtSlot === "current" ? 0 : m.courtSlot === "next" ? 1 : m.status === "pending" ? 3 : 2);
      return rank(a) - rank(b) || (a.courtId ?? 99) - (b.courtId ?? 99) || a.round - b.round || a.posIndex - b.posIndex;
    });
  const results = matches
    .filter((m) => m.status === "completed")
    .sort((a, b) => (b.completedAt ?? "").localeCompare(a.completedAt ?? ""));

  if (fixing) return <ScoreSheet match={fixing} onClose={() => setFixing(null)} onSaved={() => setFixing(null)} />;

  return (
    <Sheet
      title="Tonight"
      onClose={onClose}
      tabs={
        <SheetTabs<Tab>
          value={tab}
          onChange={setTab}
          tabs={[
            { id: "table", label: "Standings" },
            { id: "next", label: `Next (${upcoming.length})` },
            { id: "results", label: `Results (${results.length})` },
          ]}
        />
      }
    >
      {tab === "table" && <StandingsList matches={matches} tournament={tournament} mine={mine} />}

      {tab === "next" &&
        (upcoming.length === 0 ? (
          <p className="text-white/85">Every match has been played.</p>
        ) : (
          upcoming.map((m) => (
            <div key={m.id} className={`rounded-2xl border p-4 ${m.courtSlot === "current" ? "border-live/50 bg-court-panel2" : "border-court-line bg-court-panel"}`}>
              <p className="flex justify-between gap-3 text-sm text-white/80">
                <span className={`font-display uppercase ${m.courtSlot === "current" ? "text-live" : "text-gold"}`}>
                  {m.courtSlot === "current" ? `On court ${m.courtId}` : m.courtSlot === "next" ? `Next on court ${m.courtId}` : m.status === "pending" ? "Later" : "Waiting for a court"}
                </span>
                <span>{m.roundName}</span>
              </p>
              <p className="font-display uppercase font-semibold text-lg leading-tight mt-1 break-words">{versus(m)}</p>
            </div>
          ))
        ))}

      {tab === "results" &&
        (results.length === 0 ? (
          <p className="text-white/85">No match has finished yet.</p>
        ) : (
          results.map((m) => (
            <div key={m.id} className="rounded-2xl border border-court-line bg-court-panel p-4 pb-1">
              <div className="flex items-center gap-4">
                <div className="flex-1 min-w-0 font-display uppercase text-lg leading-tight">
                  {([m.player1, m.player2] as const).map((p, i) => (
                    <p key={i} className={`break-words ${p?.id === m.winnerId ? "text-gold font-bold" : "text-white/85"}`}>
                      {p?.name ?? "TBD"}
                      {p?.id === m.winnerId && <span className="sr-only"> (won)</span>}
                    </p>
                  ))}
                </div>
                <p className="shrink-0 max-w-[45%] text-right font-display tabular-nums text-xl">
                  {m.forcedEnd ? m.forcedEndReason ?? "Walkover" : formatMatchScoreLine(m)}
                </p>
              </div>
              <p className="flex items-center justify-between gap-3 text-sm text-white/80">
                {m.roundName}
                <button
                  onClick={() => setFixing(m)}
                  aria-label={`Correct the score of ${versus(m)}`}
                  className="min-h-[2.75rem] px-2 -mr-2 text-white/85 underline underline-offset-4"
                >
                  Wrong score?
                </button>
              </p>
            </div>
          ))
        ))}
    </Sheet>
  );
}
