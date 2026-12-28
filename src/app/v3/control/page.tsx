"use client";

import { useState } from "react";
import Link from "next/link";
import { motion } from "framer-motion";
import V3Gate from "@/components/v3/V3Gate";
import SwapMatchSheet from "@/components/v3/SwapMatchSheet";
import FieldSheet from "@/components/v3/FieldSheet";
import ChangeDrawSheet from "@/components/v3/ChangeDrawSheet";
import CourtScore from "@/components/v3/CourtScore";
import EventSheet from "@/components/v3/EventSheet";
import LineupBoard from "@/components/v3/LineupBoard";
import SaveResultsSheet from "@/components/v3/SaveResultsSheet";
import BracketBadge from "@/components/shared/BracketBadge";
import { ClubMark } from "@/components/shared/ClubLogo";
import { useNow } from "@/components/v3/useNow";
import { useV3Store } from "@/store/useV3Store";
import { usePinStore } from "@/store/usePinStore";
import PinBar from "@/components/scorer/PinBar";
import { buildVenueView, formatDuration, type CourtCard } from "@/lib/v3/venue";
import { canSwapOut } from "@/lib/v3/swap";
import { postWithRetry } from "@/lib/v3/retry";
import { formatName } from "@/lib/bracket/formats";
import { entrantWord, type MatchDTO } from "@/lib/types";

function CourtPanel({ card, onSwap, onLineup }: { card: CourtCard; onSwap: () => void; onLineup: () => void }) {
  const { match } = card;

  return (
    <motion.div
      layout
      className={`rounded-2xl border bg-court-panel p-4 flex flex-col gap-3 ${
        card.alert?.level === "warn" ? "border-gold/60" : card.onAir ? "border-live/40" : "border-court-line"
      }`}
    >
      <div className="flex items-center justify-between gap-2">
        <span className="font-display uppercase font-bold text-lg">{card.label}</span>
        <div className="flex items-center gap-2 shrink-0">
          {card.onAir && (
            <span className="flex items-center gap-1.5 text-xs uppercase text-live font-bold">
              <span className="w-1.5 h-1.5 rounded-full bg-live animate-pulse" /> On air
            </span>
          )}
          {card.screen === "winner" && (
            <span className="text-xs uppercase text-gold font-bold">🏅 Celebrating</span>
          )}
          {card.elapsedMs !== null && (
            <span className="text-white/85 text-sm tabular-nums">{formatDuration(card.elapsedMs)}</span>
          )}
        </div>
      </div>

      {match ? (
        <>
          <BracketBadge bracket={match.bracket} roundName={match.roundName} size="sm" />
          <CourtScore match={match} live={card.onAir} />
        </>
      ) : (
        <p className="text-white/65 text-sm py-2">No match on this court</p>
      )}

      {card.alert && (
        <p
          className={`text-xs rounded-lg px-2.5 py-1.5 ${
            card.alert.level === "warn" ? "bg-gold/15 text-gold" : "bg-white/5 text-white/80"
          }`}
        >
          {card.alert.text}
        </p>
      )}

      {/* Stacked on a phone, side by side from sm up. This used to be one row
          with `truncate shrink-0` on the second span, which is a contradiction:
          truncate makes it nowrap so its base width is the whole string, and
          shrink-0 forbids reducing it to fit. Short demo names hid it; a pair of
          real ones pushed the whole control room sideways. */}
      <div className="flex flex-col gap-0.5 text-xs text-white/70 sm:flex-row sm:items-center sm:justify-between sm:gap-2">
        <span className="truncate">
          {card.coachName ? `Coach: ${card.coachName}` : "No coach signed in"}
        </span>
        {card.upcoming && (
          <span className="truncate sm:text-right">
            Then: {card.upcoming.player1?.name ?? "TBD"} v {card.upcoming.player2?.name ?? "TBD"}
          </span>
        )}
      </div>

      <div className="grid grid-cols-2 gap-2 mt-auto">
        <Link
          href={`/v3/tv/${card.courtId}`}
          className={COURT_BUTTON}
        >
          TV screen
        </Link>
        <Link
          href={`/v3/coach/${card.courtId}`}
          className={COURT_BUTTON}
        >
          Score it
        </Link>
        {match && match.status !== "completed" && (
          <button onClick={onLineup} className={COURT_BUTTON}>
            Wrong players?
          </button>
        )}
        {canSwapOut(match) && (
          <button
            onClick={onSwap}
            className={COURT_BUTTON}
          >
            Other match
          </button>
        )}
      </div>
    </motion.div>
  );
}

const COURT_BUTTON =
  "rounded-xl border border-white/30 font-display uppercase text-sm min-h-[2.75rem] px-2 flex items-center justify-center text-center text-white";

type Panel = "lineup" | "draw" | "people" | "event";

function ControlRoom() {
  const snapshot = useV3Store((s) => s.snapshot)!;
  const pin = usePinStore((s) => s.pin);
  const now = useNow();
  const venue = buildVenueView(snapshot, now ?? 0);

  const [swapFor, setSwapFor] = useState<CourtCard | null>(null);
  const [panel, setPanel] = useState<Panel | null>(null);
  /** The court a line-up was opened from, so its match comes first. */
  const [lineupCourt, setLineupCourt] = useState<number | undefined>();
  const [busy, setBusy] = useState(false);
  const [swapRetrying, setSwapRetrying] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const pct = venue.progress.total ? Math.round((venue.progress.completed / venue.progress.total) * 100) : 0;

  async function swapIn(matchId: string, courtId: number, resetScore: boolean) {
    setError(null);
    setBusy(true);
    setSwapRetrying(false);
    const out = await postWithRetry(
      `/api/matches/${matchId}/court`,
      { courtId, slot: "current", pin, resetScore },
      () => setSwapRetrying(true)
    );
    setBusy(false);
    setSwapRetrying(false);

    if (out.kind === "offline") {
      setError("No connection — nothing on the courts has changed. Try again in a moment.");
      return;
    }
    if (out.kind === "rejected") {
      setError(out.error);
      return;
    }
    setSwapFor(null);
    useV3Store.getState().refresh();
  }

  return (
    <main className="min-h-[100svh] flex flex-col gap-4 py-4 clear-sides max-w-5xl mx-auto w-full">
      <header className="flex items-center justify-between gap-3 pt-2">
        <div className="flex items-center gap-3 min-w-0">
          <ClubMark size={40} />
          <div className="min-w-0">
            <p className="font-display uppercase tracking-[0.3em] text-gold/85 text-xs">Control room</p>
            <h1 className="font-display uppercase font-bold text-2xl leading-tight">{formatName(snapshot.tournament.format)}</h1>
          </div>
        </div>
        <Link
          href="/v3"
          className="shrink-0 rounded-xl border border-white/30 min-h-[2.75rem] px-4 flex items-center font-display uppercase text-sm"
        >
          Home
        </Link>
      </header>

      {error && <p className="text-sm text-red-300">{error}</p>}

      {/* The four things an evening goes wrong in, one tap each. */}
      <div className="grid grid-cols-2 sm:grid-cols-4 land:grid-cols-4 gap-2">
        {(
          [
            ["lineup", "Fix the line-up", "Trade places, or put somebody new in"],
            ["people", "Who's playing", "Somebody arriving or leaving"],
            ["draw", "Change the draw", "Another type, or draw it again"],
            ["event", "Standings", "The table, next and results"],
          ] as Array<[Panel, string, string]>
        ).map(([id, title, detail]) => (
          <button
            key={id}
            onClick={() => {
              setLineupCourt(undefined);
              setPanel(id);
            }}
            className="rounded-2xl border border-gold/60 bg-court-panel2 px-4 py-3 text-left min-h-[4.5rem]"
          >
            <span className="block font-display uppercase font-bold text-lg leading-tight text-gold">{title}</span>
            <span className="block text-white/85 text-sm leading-snug mt-0.5 land:hidden">{detail}</span>
          </button>
        ))}
      </div>

      {/* progress */}
      <div className="rounded-2xl border border-court-line bg-court-panel p-4">
        <div className="flex items-center justify-between gap-3 mb-2">
          <span className="font-display uppercase text-base text-white">
            <span className="tabular-nums text-gold">
              {venue.progress.completed} of {venue.progress.total}
            </span>{" "}
            matches played
          </span>
          <PinBar />
        </div>
        <div className="h-2 rounded-full bg-white/10 overflow-hidden">
          <motion.div
            className="h-full bg-gold rounded-full"
            initial={false}
            animate={{ width: `${pct}%` }}
            transition={{ duration: 0.6 }}
          />
        </div>
        {venue.alertCount > 0 && (
          <p className="text-gold text-xs mt-2">
            {venue.alertCount} court{venue.alertCount === 1 ? " needs" : "s need"} attention
          </p>
        )}
      </div>

      {/* courts */}
      <section className="grid gap-3 md:grid-cols-2 land:grid-cols-2">
        {venue.courts.map((card) => (
          <CourtPanel
            key={card.courtId}
            card={card}
            onSwap={() => setSwapFor(card)}
            onLineup={() => {
              setLineupCourt(card.courtId);
              setPanel("lineup");
            }}
          />
        ))}
        {venue.courts.length === 0 && (
          <p className="text-white/70 text-sm">No courts configured — seed the tournament in setup.</p>
        )}
      </section>

      <SaveResultsSheet />

      {/* the pool nobody has been called from yet */}
      <section className="rounded-2xl border border-court-line bg-court-panel p-4">
        <h2 className="font-display uppercase text-sm text-white/85 mb-2">
          Waiting to be called <span className="text-white/65">({venue.queue.length})</span>
        </h2>
        {venue.queue.length === 0 ? (
          <p className="text-white/65 text-sm">Nothing waiting — every playable match is on a court.</p>
        ) : (
          <div className="flex flex-col gap-1.5">
            {venue.queue.slice(0, 8).map((m) => (
              <p key={m.id} className="text-white/90 text-base">
                <span className="text-white/75 font-display uppercase text-sm mr-2">{m.roundName}</span>
                {m.player1?.name ?? "TBD"} v {m.player2?.name ?? "TBD"}
              </p>
            ))}
            {venue.queue.length > 8 && (
              <p className="text-white/85 text-sm">+ {venue.queue.length - 8} more</p>
            )}
          </div>
        )}
        <p className="text-white/85 text-sm mt-2">
          Called automatically as courts free up, resting the {entrantWord(snapshot.tournament.format, snapshot.tournament.discipline, true)} who just played.
        </p>
      </section>

      {/* Clearance for the fixed "not updating" band, which would otherwise sit
          permanently on top of these two buttons the moment the poll drops —
          exactly when somebody reaches for the board. */}
      <div className="flex gap-2 clear-band">
        <Link
          href="/v3/board"
          className="flex-1 text-center rounded-2xl border border-court-line font-display uppercase text-sm py-3 text-white/70"
        >
          Big board
        </Link>
        <Link
          href="/v3/ceremony"
          className={`flex-1 text-center rounded-2xl font-display uppercase text-sm py-3 ${
            venue.ceremonyRunning ? "bg-gold text-court-bg font-bold" : "border border-court-line text-white/70"
          }`}
        >
          {venue.ceremonyRunning ? "Ceremony running" : "Ceremony"}
        </Link>
      </div>

      {panel === "lineup" && <LineupBoard courtId={lineupCourt} onClose={() => setPanel(null)} />}
      {panel === "people" && <FieldSheet onClose={() => setPanel(null)} />}
      {panel === "draw" && <ChangeDrawSheet onClose={() => setPanel(null)} />}
      {panel === "event" && <EventSheet onClose={() => setPanel(null)} />}

      {swapFor?.match && (
        <SwapMatchSheet
          courtId={swapFor.courtId}
          outgoing={swapFor.match}
          matches={snapshot.matches}
          busy={busy}
          retrying={swapRetrying}
          format={snapshot.tournament.format}
          discipline={snapshot.tournament.discipline}
          onPick={(matchId, resetScore) => swapIn(matchId, swapFor.courtId, resetScore)}
          onClose={() => setSwapFor(null)}
        />
      )}
    </main>
  );
}

export default function ControlRoomPage() {
  return (
    <V3Gate>
      <ControlRoom />
    </V3Gate>
  );
}
