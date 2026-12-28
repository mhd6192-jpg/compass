"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import Link from "next/link";
import { useParams } from "next/navigation";
import { motion } from "framer-motion";
import { serveInfo } from "@/lib/scoring/serve";
import { ServeBadge, ServeHandover, useServeHandover } from "@/components/v3/ServeIndicator";
import SwapMatchSheet from "@/components/v3/SwapMatchSheet";
import LineupBoard, { Choice } from "@/components/v3/LineupBoard";
import ScoreSheet from "@/components/v3/ScoreSheet";
import EventSheet from "@/components/v3/EventSheet";
import Sheet from "@/components/v3/Sheet";
import { canSwapOut, isPartScored } from "@/lib/v3/swap";
import { postWithRetry } from "@/lib/v3/retry";
import { useOutbox } from "@/components/v3/useOutbox";
import { enqueue as enqueuePoint, clearMatch as clearOutboxMatch, forgetConfirmed, pendingFor, popLast, queuedFor } from "@/lib/v3/outbox";
import V3Gate from "@/components/v3/V3Gate";
import { useNow } from "@/components/v3/useNow";
import { freshnessOf } from "@/lib/staleness";
import PinBar from "@/components/scorer/PinBar";
import BracketBadge from "@/components/shared/BracketBadge";
import { ClubMark } from "@/components/shared/ClubLogo";
import { useV3Store } from "@/store/useV3Store";
import { useV3CoachStore } from "@/store/useV3CoachStore";
import { usePinStore } from "@/store/usePinStore";
import { applyPoint, stateFromDTO, toDTO } from "@/lib/scoring/engine";
import { formatMatchScoreLine } from "@/lib/scoring/format";
import { MatchDTO, TiebreakMode, isPointsRace, matchFormatLabel } from "@/lib/types";
import { pressureInfo } from "@/lib/scoring/pressure";
import { currentOnCourt, emptyCourtStage, nextOnCourt, resolveCourtScreen } from "@/lib/v2/stage";

/**
 * Must stay OUTSIDE `ScorePad`. Declared inside, React sees a brand-new
 * component type on every render, unmounts both tap zones and mounts fresh
 * ones — which replayed the score's pop-in animation on every 800ms poll and
 * made the numbers look like they were permanently twitching.
 */
/**
 * One side of the scoring pad.
 *
 * Deliberately has no disabled state. It used to take one, wired to the same
 * `busy` flag as the administrative buttons — so a coach who scored the first
 * point before pressing Go Live triggered a court call that, on dead wifi,
 * retries for about thirty-seven seconds, and the pad went dead for all of it.
 * The message on screen said "keep scoring, it will catch up" while the only
 * way to score was greyed out.
 *
 * Scoring must never be blocked on the network. That is the entire reason the
 * point queue exists: a tap is a fact that already happened, recorded locally
 * and sent whenever the signal comes back.
 */
function TapSide({
  match,
  slot,
  onTap,
  serve,
  pressure,
}: {
  match: MatchDTO;
  slot: 1 | 2;
  onTap: (slot: 1 | 2) => void;
  serve: ReturnType<typeof serveInfo>;
  pressure: ReturnType<typeof pressureInfo>;
}) {
  const st = match.state;
  const i = slot - 1;
  const player = slot === 1 ? match.player1 : match.player2;
  const games = st.currentSet?.games[i] ?? 0;
  const points = st.currentGame?.display[i] ?? "—";
  const race = isPointsRace(st.config.tiebreakMode);
  const onMatchPoint = !!pressure && (pressure.suddenDeath || pressure.matchPointFor === slot);

  return (
    <button
      onClick={() => onTap(slot)}
      className={`v3-tap flex-1 min-h-0 min-w-0 rounded-3xl border-[3px] bg-court-panel active:border-gold active:bg-court-panel2 ${
        serve?.slot === slot ? "border-gold/80" : "border-court-line"
      }`}
    >
      <span className="h-full w-full flex flex-col items-center justify-center gap-[2cqh] px-3 py-2">
        {/* Clamped, because the zone has a fixed share of a phone and the name is
            the only thing in it with no bound. Measured at 320x568 with a 61-
            character americano pairing: the name pushed the SCORE 20px past the
            zone's own border and over the zone below it. A name that long is
            getting shortened somewhere either way; better in the name than in the
            number the coach is trying to read. */}
        <span className="v3-tap-name font-display uppercase font-bold text-center leading-[1.1] break-words line-clamp-2 max-w-full">
          {player?.name ?? "TBD"}
        </span>
        {/* Only on the serving side, so a glance at the phone answers "who serves?"
            without counting points back. */}
        {(onMatchPoint || serve?.slot === slot) && (
          <span className="flex items-center justify-center gap-2 flex-wrap">
            <ServeBadge serve={serve} slot={slot} size="0.75rem" ballSize={18} />
            {onMatchPoint && (
              <motion.span
                initial={{ opacity: 0, scale: 0.8 }}
                animate={{ opacity: 1, scale: 1 }}
                className={`rounded-full px-3 py-1 text-xs font-display font-bold uppercase tracking-wider ${
                  pressure!.suddenDeath ? "bg-live text-white" : "bg-gold text-court-bg"
                }`}
              >
                {pressure!.suddenDeath ? "Sudden death" : "Match point"}
              </motion.span>
            )}
          </span>
        )}
        {/* Three numbers with their names under them. They were one grey line of
            small print — "Sets 1 · Games 4" — which nobody could read with the
            phone on a bench, and a coach on their feet had to stop to. */}
        <span className="flex items-end justify-center gap-[5cqw] tabular-nums font-display font-bold leading-none">
          {!race && st.config.bestOfSets > 1 && <Count value={st.setsWon[i]} label="Sets" />}
          {!race && <Count value={games} label="Games" />}
          <span className="flex flex-col items-center gap-[1cqh]">
            {/* Animates only when the displayed point actually changes — no `key` on a
                poll-varying value, so a re-render with the same score is silent. */}
            <motion.span
              key={points}
              initial={{ scale: 0.72, opacity: 0.45 }}
              animate={{ scale: 1, opacity: 1 }}
              transition={{ type: "spring", bounce: 0.45, duration: 0.3 }}
              className={`text-gold ${race ? "v3-tap-race" : "v3-tap-points"}`}
            >
              {points}
            </motion.span>
            <span className="v3-tap-label uppercase font-medium text-white/85">Points</span>
          </span>
        </span>
      </span>
    </button>
  );
}

function Count({ value, label }: { value: number; label: string }) {
  return (
    <span className="flex flex-col items-center gap-[1cqh]">
      <span className="v3-tap-count text-white">{value}</span>
      <span className="v3-tap-label uppercase font-medium text-white/85">{label}</span>
    </span>
  );
}

/**
 * The queue, made visible.
 *
 * A coach whose taps are piling up needs to know two things: that nothing has
 * been lost, and that they should keep going. Silence would read as the app
 * being broken, and a scary red error would make them stop scoring — which is
 * the one thing that actually loses data.
 */
function OutboxBanner({ queued, status }: { queued: number; status: string }) {
  if (queued === 0 && status !== "error") return null;

  const offline = status === "offline";
  return (
    <motion.div
      initial={{ opacity: 0, y: -8 }}
      animate={{ opacity: 1, y: 0 }}
      className={`shrink-0 flex items-center gap-2.5 rounded-xl px-3 py-2 text-xs ${
        offline ? "bg-gold/15 text-gold border border-gold/30" : "bg-white/5 text-white/85 border border-white/10"
      }`}
    >
      <span className={offline ? "" : "animate-pulse"}>{offline ? "📴" : "☁️"}</span>
      <span className="flex-1 min-w-0">
        {offline
          ? `No connection — ${queued} point${queued === 1 ? "" : "s"} saved on this phone. Keep scoring.`
          : `Sending ${queued} point${queued === 1 ? "" : "s"}…`}
      </span>
    </motion.div>
  );
}

function ScorePad({ match, onTap }: { match: MatchDTO; onTap: (slot: 1 | 2) => void }) {
  const serve = serveInfo(match.state);
  const handedTo = useServeHandover(serve, match.id);
  const handoverName = handedTo === 1 ? match.player1?.name : handedTo === 2 ? match.player2?.name : null;
  const pressure = match.status === "in_progress" ? pressureInfo(match.state, match.state.config) : null;

  return (
    <div className="flex-1 min-h-0 min-w-0 flex flex-col land:flex-row gap-3 land:mb-2 relative">
      <TapSide match={match} slot={1} onTap={onTap} serve={serve} pressure={pressure} />
      <TapSide match={match} slot={2} onTap={onTap} serve={serve} pressure={pressure} />
      {handoverName && <ServeHandover key={`serve-${handedTo}-${match.state.totalPoints}`} name={handoverName} />}
    </div>
  );
}

function Action({ icon, label, onClick, disabled }: { icon: string; label: string; onClick: () => void; disabled: boolean }) {
  return (
    <button
      onClick={onClick}
      disabled={disabled}
      className="rounded-xl border border-white/30 bg-court-panel min-h-[3.25rem] px-1 flex flex-col items-center justify-center text-white disabled:opacity-50"
    >
      <span aria-hidden className="text-xl leading-none">{icon}</span>
      <span className="font-display uppercase text-sm leading-tight">{label}</span>
    </button>
  );
}

function CoachConsole({ courtId }: { courtId: number }) {
  const snapshot = useV3Store((s) => s.snapshot)!;
  const lastSyncAt = useV3Store((s) => s.lastSyncAt);
  const now = useNow();
  const pin = usePinStore((s) => s.pin);
  const coachName = useV3CoachStore((s) => s.name);
  const setCourt = useV3CoachStore((s) => s.setCourt);

  const [error, setError] = useState<string | null>(null);
  const [pinInvalid, setPinInvalid] = useState(false);
  const [busy, setBusy] = useState(false);
  const [confirmWin, setConfirmWin] = useState<{ slot: 1 | 2; winnerName: string } | null>(null);
  const [retireOpen, setRetireOpen] = useState(false);
  const [retireSlot, setRetireSlot] = useState<1 | 2 | null>(null);
  const [retireReason, setRetireReason] = useState("Retired");
  const [swapOpen, setSwapOpen] = useState(false);
  const [lineupOpen, setLineupOpen] = useState(false);
  const [eventOpen, setEventOpen] = useState(false);
  const [moreOpen, setMoreOpen] = useState(false);
  // The match as it was when the sheet opened. Correcting a result reopens it,
  // and the sheet must not change under the coach's thumbs when that lands.
  const [scoreFor, setScoreFor] = useState<MatchDTO | null>(null);
  const [swapRetrying, setSwapRetrying] = useState(false);
  const [courtRetrying, setCourtRetrying] = useState(false);

  // Remember this court for next time the coach opens the app.
  useEffect(() => {
    setCourt(courtId);
  }, [courtId, setCourt]);

  const court = snapshot.courts.find((c) => c.id === courtId);
  const courtLabel = court?.label ?? `Court ${courtId}`;
  const stage = snapshot.v2.courts.find((c) => c.courtId === courtId) ?? emptyCourtStage(courtId);
  const allPlayed = snapshot.progress.total > 0 && snapshot.progress.completed === snapshot.progress.total;
  const view = resolveCourtScreen({ courtId, stage, matches: snapshot.matches, allPlayed, ceremony: snapshot.v2.ceremony, courtIds: snapshot.courts.map((c) => c.id) });

  const onCourt = currentOnCourt(snapshot.matches, courtId);
  const upNext = nextOnCourt(snapshot.matches, courtId);
  // While the TV is frozen on a winner the court has usually already been given
  // its next match, so the console follows the TV rather than the queue.
  const match = view.screen === "winner" || view.screen === "live" ? view.match : onCourt;

  const config = useMemo(
    () => ({
      bestOfSets: snapshot.tournament.bestOfSets,
      tiebreakMode: snapshot.tournament.tiebreakMode as TiebreakMode,
      raceTarget: snapshot.tournament.raceTarget || undefined,
      serveEvery: snapshot.tournament.serveEvery || undefined,
      raceWinBy: snapshot.tournament.raceWinBy || undefined,
      // A rotating format played as sets can have a set length of its own, and the
      // console predicts "does this tap end the match" from this very config.
      gamesPerSet: snapshot.tournament.gamesPerSet || undefined,
      goldenPoint: snapshot.tournament.goldenPoint || undefined,
    }),
    [
      snapshot.tournament.bestOfSets,
      snapshot.tournament.tiebreakMode,
      snapshot.tournament.raceTarget,
      snapshot.tournament.serveEvery,
      snapshot.tournament.raceWinBy,
      snapshot.tournament.gamesPerSet,
      snapshot.tournament.goldenPoint,
    ]
  );

  const liveStateRef = useRef<{ matchId: string; state: ReturnType<typeof stateFromDTO> } | null>(null);
  useEffect(() => {
    liveStateRef.current = null;
  }, [match?.id]);

  const outbox = useOutbox({
    pin,
    onUnauthorized: () => setPinInvalid(true),
    onDesync: (matchId, message) => {
      // The server is the record. Drop the local guess and show what it says.
      liveStateRef.current = null;
      clearOutboxMatch(matchId);
      setError(`${message} The score has been reloaded from the match record — please check it.`);
      useV3Store.getState().refresh();
    },
    onAccepted: () => useV3Store.getState().refresh(),
  });
  const queued = match ? pendingFor(match.id) : 0;

  /**
   * Pull a different match onto this court's current slot.
   *
   * Retried rather than queued: placing a match is an instruction about which
   * match starts next, and firing it from a durable queue minutes later could
   * pull a court out from under whatever the coach did after giving up — not
   * least starting the original match, which scoring lets them do offline.
   * Re-sending is harmless in itself, since placing a match already on that slot
   * changes nothing.
   */
  async function swapIn(matchId: string, resetScore: boolean) {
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
      setError("No connection — the match on this court has not changed. Try again in a moment.");
      return;
    }
    if (out.kind === "rejected") {
      if (out.status === 401) setPinInvalid(true);
      setError(out.error);
      return;
    }
    setSwapOpen(false);
    useV3Store.getState().refresh();
  }

  /**
   * Take the TV over, or hand it back.
   *
   * Retried rather than queued, for the same reason as the match swap: both are
   * instructions about what a screen shows now. A "finish" replayed from a
   * durable queue would drop the TV out of a celebration — or worse, off a match
   * that has since started — at a moment nobody asked for. Re-sending within the
   * retry window is safe: both actions just set the court's stage, so applying
   * one twice lands on the same state.
   */
  async function callCourt(action: "live" | "finish", matchId?: string) {
    setError(null);
    setBusy(true);
    setCourtRetrying(false);
    const out = await postWithRetry(`/api/v2/court/${courtId}`, { action, matchId, pin, coachName }, () =>
      setCourtRetrying(true)
    );
    setBusy(false);
    setCourtRetrying(false);

    if (out.kind === "offline") {
      setError(
        action === "finish"
          ? "No connection — the screen is still celebrating. Try again in a moment."
          : "No connection — the screen has not gone live yet. Keep scoring, it will catch up."
      );
      return false;
    }
    if (out.kind === "rejected") {
      if (out.status === 401) setPinInvalid(true);
      setError(out.error);
      return false;
    }
    useV3Store.getState().refresh();
    return true;
  }

  /**
   * Taps go to the durable queue, never straight to the network.
   *
   * The queue is what makes a dropped connection a non-event: the coach keeps
   * scoring, the screen keeps up, and the points post themselves when the wifi
   * comes back. `serverPoints` is deliberately read from the last server
   * snapshot rather than the optimistic state, because that is what the
   * sequence number has to be relative to.
   */
  function submitPoint(slot: 1 | 2, matchId: string) {
    const fromServer = useV3Store.getState().serverPointsFor(matchId);
    enqueuePoint(matchId, slot, fromServer);
  }

  function scoreNow(slot: 1 | 2, target: MatchDTO) {
    const base =
      liveStateRef.current && liveStateRef.current.matchId === target.id ? liveStateRef.current.state : stateFromDTO(target.state);
    const { state: newState } = applyPoint(base, slot, config);
    setError(null);
    liveStateRef.current = { matchId: target.id, state: newState };
    useV3Store.getState().optimisticPoint(target.id, toDTO(newState, config));
    submitPoint(slot, target.id);
  }

  function handleTap(slot: 1 | 2) {
    if (!match || match.status === "completed") return;
    // A coach who starts scoring without pressing Go Live still gets the TV: the
    // screen going live is the thing they must never have to remember.
    if (stage.stage !== "live" || stage.activeMatchId !== match.id) {
      void callCourt("live", match.id);
    }
    const base =
      liveStateRef.current && liveStateRef.current.matchId === match.id ? liveStateRef.current.state : stateFromDTO(match.state);
    const { state: newState, tier } = applyPoint(base, slot, config);
    // A tap the coach can feel land — outdoors, mid-match, nobody watches the screen.
    if (typeof navigator !== "undefined" && "vibrate" in navigator) {
      navigator.vibrate(tier === "match" ? [40, 60, 80] : tier === "point" ? 12 : 30);
    }
    if (tier === "match") {
      // Read the winner off the resulting state, not from who tapped — under the
      // points-race formats the deciding point is often scored by the losing side.
      const winSlot = newState.matchWinnerSlot ?? slot;
      setConfirmWin({ slot, winnerName: (winSlot === 1 ? match.player1?.name : match.player2?.name) ?? "" });
      return;
    }
    scoreNow(slot, match);
  }

  /** Rebuild the displayed score from the server's version plus whatever is still queued. */
  function repaintFromQueue(matchId: string): boolean {
    const serverState = useV3Store.getState().serverStateFor(matchId);
    if (!serverState) {
      liveStateRef.current = null;
      useV3Store.getState().refresh();
      return false;
    }
    let rebuilt = stateFromDTO(serverState);
    for (const q of queuedFor(matchId)) rebuilt = applyPoint(rebuilt, q.slot, config).state;
    liveStateRef.current = { matchId, state: rebuilt };
    useV3Store.getState().optimisticPoint(matchId, toDTO(rebuilt, config));
    return true;
  }

  /**
   * Put the queue back on the pad after a reload.
   *
   * The store holds the local view while taps are still queued, so the score
   * cannot jump backwards mid-match — but it does that by re-using the previous
   * in-memory snapshot, and a reload has destroyed it. The first poll then
   * adopts the SERVER's match, which is behind by every unsent tap, and each
   * later poll freezes on that same pre-queue version: the coach comes back to a
   * phone showing a score lower than the one they had, for as long as the
   * outage lasts. The queue itself survives in localStorage; only the picture
   * was lost, so it is rebuilt from the queue the moment there is a server state
   * to rebuild it onto.
   */
  const repaintedFor = useRef<string | null>(null);
  useEffect(() => {
    const id = match?.id;
    if (!id || repaintedFor.current === id) return;
    if (pendingFor(id) === 0) return;
    if (repaintFromQueue(id)) repaintedFor.current = id;
    // Only on the match this console is showing, and only while its queue is
    // still holding taps the server has not confirmed.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [match?.id, snapshot]);

  /**
   * Take back the last point.
   *
   * If that point is still sitting in the phone's queue it never reached the
   * server, so it is simply removed from the queue — which is also what makes
   * undo work with no connection at all. Sending an undo in that situation would
   * be actively wrong: the server would delete a different, older point that was
   * genuinely scored.
   *
   * Only once the queue is empty does the undo belong to the server, and then it
   * carries the seq it means to remove, so a lost reply cannot make a second
   * point disappear.
   */
  async function undo() {
    if (!match) return;
    setError(null);

    if (popLast(match.id)) {
      repaintFromQueue(match.id);
      return;
    }

    setBusy(true);
    const expectedLastSeq = useV3Store.getState().serverPointsFor(match.id);
    const out = await postWithRetry<{ removed: boolean }>(
      `/api/matches/${match.id}/undo`,
      // `reopen` makes taking a result back safe to repeat. Without it, a second
      // attempt finds the match open again and removes a point from it.
      { pin, expectedLastSeq: expectedLastSeq || undefined, reopen: match.status === "completed" || undefined },
      () => setCourtRetrying(true)
    );
    setBusy(false);
    setCourtRetrying(false);

    if (out.kind === "offline") {
      setError("No connection — nothing was undone. Try again in a moment.");
      return;
    }
    if (out.kind === "rejected") {
      if (out.status === 401) setPinInvalid(true);
      setError(out.error);
      return;
    }
    // The server can accept the request and still remove nothing: the undo
    // carries the sequence the console thought was last, and the server refuses
    // when that is not the sequence it holds — which is what makes a replayed
    // undo safe. That refusal was being read as success, so a coach who undid a
    // point they had only just scored was told it had worked while the score sat
    // where it was. Say so, and resync.
    if (out.data?.removed === false) {
      setError("Nothing was undone — the score had already moved. Check it and try again.");
      liveStateRef.current = null;
      useV3Store.getState().refresh();
      return;
    }
    // The server has one point fewer than it had. The queue numbers the next tap
    // from the highest sequence it has had confirmed, so that has to come down
    // too — otherwise every tap after an undo claims a place the match no longer
    // has and is refused as out of step.
    forgetConfirmed(match.id);
    liveStateRef.current = null;
    useV3Store.getState().refresh();
  }

  /**
   * End the match early — a retirement, an injury, a no-show.
   *
   * Retried rather than queued, and this is the one where the distinction bites
   * hardest: ending a match sends its winner into the next round and can trigger
   * a decider or the semifinals. Replaying that from a durable queue minutes
   * later would push those consequences into a draw that has moved on. Points
   * are additive and checked against a sequence; a result is structural.
   *
   * It also waits for any unsent taps, so the queue cannot arrive after the
   * match has been closed and be rejected as points on a finished match.
   */
  async function retire() {
    if (!match || !retireSlot) return;
    setError(null);

    if (pendingFor(match.id) > 0) {
      setError("Some points have not been sent yet — wait for those to go through, then end the match.");
      return;
    }

    setBusy(true);
    setCourtRetrying(false);
    const out = await postWithRetry(
      `/api/matches/${match.id}/force-end`,
      { winnerSlot: retireSlot, reason: retireReason.trim() || "Retired", pin },
      () => setCourtRetrying(true)
    );
    setBusy(false);
    setCourtRetrying(false);

    if (out.kind === "offline") {
      setError("No connection — the match has not been ended. Try again in a moment.");
      return;
    }
    if (out.kind === "rejected") {
      if (out.status === 401) setPinInvalid(true);
      setError(out.error);
      return;
    }
    setRetireOpen(false);
    setRetireSlot(null);
    useV3Store.getState().refresh();
  }

  const header = (
    <header className="flex items-center justify-between gap-3 pb-3 land:pb-1.5 clear-notch sticky top-0 bleed z-20">
      <div className="flex items-center gap-3 min-w-0">
        <ClubMark size={30} />
        <div className="min-w-0">
          <p className="font-display uppercase tracking-[0.2em] text-gold text-xs hidden sm:block land:hidden">Coach console</p>
          <h1 className="font-display text-xl uppercase font-bold leading-none truncate">{courtLabel}</h1>
          {/* Under the court's name, not beside it: on a phone the two together
              left no room for the number, which is the part that matters. */}
          {stage.stage === "live" && (
            <p className="flex items-center gap-1 text-xs uppercase text-live font-bold leading-none mt-1">
              <span className="w-1.5 h-1.5 rounded-full bg-live animate-pulse" /> On air
            </p>
          )}
        </div>
      </div>
      <div className="flex items-center gap-2 shrink-0">
        <PinBar invalid={pinInvalid} onDismissInvalid={() => setPinInvalid(false)} />
        <button
          onClick={() => setEventOpen(true)}
          className="rounded-xl border border-gold/60 text-gold font-display uppercase text-sm px-3 min-h-[2.75rem]"
        >
          Standings
        </button>
      </div>
    </header>
  );

  const footerLinks = (
    <div className="flex items-center justify-center gap-x-6 mt-6 mb-10 safe-bottom flex-wrap">
      <Link href="/v3/coach?change=1" className="text-white/85 text-sm underline underline-offset-4 py-2.5 px-1">
        Change court
      </Link>
      <Link href={`/v3/tv/${courtId}`} className="text-white/85 text-sm underline underline-offset-4 py-2.5 px-1">
        Open this court&apos;s TV
      </Link>
      <Link href="/v3/ceremony" className="text-white/85 text-sm underline underline-offset-4 py-2.5 px-1">
        Awards
      </Link>
    </div>
  );

  // --- ceremony takes over every screen in the venue -----------------------
  if (snapshot.v2.ceremony.stage !== "idle") {
    return (
      <main className="min-h-screen p-4 max-w-lg mx-auto flex flex-col">
        {header}
        <div className="flex-1 flex flex-col items-center justify-center text-center gap-4">
          <p className="text-5xl">🏆</p>
          <h2 className="font-display uppercase text-xl">The awards presentation is on the screens</h2>
          <p className="text-white/80 text-sm">Court screens return to normal when the presentation is closed.</p>
          <Link href="/v3/ceremony" className="rounded-xl bg-gold text-court-bg font-display uppercase font-bold px-6 py-3">
            Open the announcer remote
          </Link>
        </div>
        {footerLinks}
      </main>
    );
  }

  // The live pad is a fixed tapping surface, so it gets a definite height and
  // is not allowed to scroll; every other state on this console is an ordinary
  // page that may run as long as it likes.
  const scoring = view.screen === "live";

  // The "this screen is not updating" band is fixed to the bottom of every v3
  // screen. While scoring, this page is a definite `h-[100svh] overflow-hidden`
  // whose last child is the Undo / Edit score / Retire row — so the band landed
  // squarely on top of it, and with nothing to scroll the row could not be
  // brought back. Measured on a 390x844 phone: the band covered 762-844 and the
  // row sat 770-816, entirely underneath it. Worse than hidden: the band is
  // `pointer-events-none`, so a coach reaching for the warning pressed whichever
  // of Undo, Edit score or Retire was under their thumb, and the band was drawn
  // over the result.
  //
  // The clearance is only taken while the band is actually up. The scoring pad
  // spent a whole commit earning its height back, and a permanent 112px reserved
  // against a warning that is almost never on screen would hand it straight back.
  const lost = freshnessOf(lastSyncAt, now).level === "lost";

  return (
    <main
      className={`clear-sides w-full mx-auto flex flex-col ${
        scoring ? "max-w-3xl land:max-w-none h-[100svh] overflow-hidden" : "max-w-lg land:max-w-3xl min-h-[100svh]"
      } ${lost ? "clear-band" : ""}`}
    >
      {header}

      {error && <p className="text-live text-sm text-center mt-3">{error}</p>}

      {/* --- held winner: the TV is frozen until this button is pressed ----- */}
      {view.screen === "winner" && match && (
        <div className="flex-1 flex flex-col justify-center gap-5 land:gap-3 py-6 land:py-3">
          <div className="rounded-3xl border-2 border-gold bg-court-panel p-6 land:py-3 text-center">
            <p className="text-5xl mb-2 land:hidden">🏆</p>
            <p className="font-display uppercase tracking-[0.2em] text-gold text-sm mb-2 land:mb-1">Winner on {courtLabel}</p>
            <h2 className="font-display font-bold uppercase text-3xl text-gold break-words">{view.winnerName}</h2>
            <p className="text-white/90 text-lg leading-snug mt-2 land:mt-1">
              beat {view.loserName}
              {match.forcedEnd ? ` · ${match.forcedEndReason ?? "walkover"}` : ` · ${formatMatchScoreLine(match)}`}
            </p>
          </div>

          <p className="text-white/85 text-sm text-center px-4">
            The TV is holding this celebration. Finish when the players have left the court.
          </p>

          <button
            onClick={() => callCourt("finish")}
            disabled={busy}
            className="rounded-2xl bg-gold text-court-bg font-display uppercase font-bold text-xl py-6 disabled:opacity-50"
          >
            {courtRetrying ? "Reconnecting…" : "Finish · back to standings"}
          </button>

          <button
            onClick={undo}
            disabled={busy}
            className="rounded-xl border border-court-line text-white/85 font-display uppercase text-sm py-3"
          >
            Undo last point (wrong result)
          </button>
          <button
            onClick={() => setScoreFor(match)}
            disabled={busy}
            className="rounded-xl border border-court-line text-white/85 font-display uppercase text-sm py-3 disabled:opacity-50"
          >
            Type the right score
          </button>

          {upNext && (
            <p className="text-white/85 text-sm text-center">
              Up next here: {upNext.player1?.name ?? "TBD"} vs {upNext.player2?.name ?? "TBD"}
            </p>
          )}
        </div>
      )}

      {/* --- live scoring --------------------------------------------------- */}
      {view.screen === "live" && match && (
        <div className="flex-1 min-h-0 flex flex-col gap-3 land:gap-2 pt-3 land:pt-2">
          <OutboxBanner queued={queued} status={outbox.status} />
          <div className="shrink-0 flex items-center justify-between gap-2">
            <BracketBadge bracket={match.bracket} roundName={match.roundName} size="sm" />
            <span className="text-white/85 text-sm font-display tabular-nums truncate">
              {match.status !== "in_progress"
                ? "Ready: the first point starts the clock"
                : match.state.completedSets.length > 0 && !isPointsRace(config.tiebreakMode)
                  ? `Sets played: ${match.state.completedSets.map((x) => `${x.games[0]}–${x.games[1]}`).join("  ")}`
                  : matchFormatLabel(config.bestOfSets, match.state.config)}
            </span>
          </div>

          {/* Held sideways, the two sides of the court are side by side and the
              buttons stand in a column at the edge, under a thumb. */}
          <div className="flex-1 min-h-0 flex flex-col land:flex-row gap-3">
            <ScorePad match={match} onTap={handleTap} />

            {/* Players and Change are here as well as on the start screen because
                the wrong names are usually noticed a few points in, once the
                coach looks up at the TV. Both ask before they wipe anything. */}
            <div className="shrink-0 grid grid-cols-4 gap-2 land:grid-cols-1 land:w-24 mb-3 land:mb-2">
              <Action onClick={undo} disabled={busy} icon="↶" label="Undo" />
              <Action onClick={() => setScoreFor(match)} disabled={busy} icon="✎" label="Score" />
              <Action onClick={() => setLineupOpen(true)} disabled={busy} icon="⇄" label="Players" />
              <Action onClick={() => setMoreOpen(true)} disabled={busy} icon="⋯" label="More" />
            </div>
          </div>
        </div>
      )}

      {/* --- a match is on the court but the TV is not showing it yet ------- */}
      {view.screen !== "live" && view.screen !== "winner" && match && (
        <div className="flex-1 flex flex-col justify-center gap-4 py-5">
          <div className="rounded-3xl border border-court-line bg-court-panel p-6 land:p-4 text-center">
            <BracketBadge bracket={match.bracket} roundName={match.roundName} size="sm" />
            <div className="mt-3 flex flex-col land:flex-row items-center justify-center gap-1 land:gap-6">
              <p className="font-display font-bold uppercase text-3xl leading-tight break-words land:flex-1 land:text-right">{match.player1?.name ?? "TBD"}</p>
              <p className="text-gold font-display uppercase text-base">vs</p>
              <p className="font-display font-bold uppercase text-3xl leading-tight break-words land:flex-1 land:text-left">{match.player2?.name ?? "TBD"}</p>
            </div>
          </div>

          <button
            onClick={() => callCourt("live", match.id)}
            disabled={busy || !match.player1 || !match.player2}
            className="rounded-2xl bg-gold text-court-bg font-display uppercase font-bold text-2xl py-6 land:py-4 disabled:opacity-50"
          >
            {courtRetrying ? "Reconnecting…" : "▶ Start match"}
          </button>
          <p className="text-white/80 text-sm text-center -mt-2">This also puts the scoreboard on the court&apos;s TV.</p>

          <div className="grid grid-cols-1 land:grid-cols-2 gap-3">
            <button
              onClick={() => setLineupOpen(true)}
              disabled={busy}
              className="rounded-2xl border-2 border-gold/60 px-4 py-3 text-left disabled:opacity-50"
            >
              <span className="block font-display uppercase font-bold text-gold text-lg">Wrong players?</span>
              <span className="block text-white/85 text-sm">Swap somebody, or put a new name in.</span>
            </button>
            {canSwapOut(match) && (
              <button
                onClick={() => setSwapOpen(true)}
                disabled={busy}
                className="rounded-2xl border-2 border-court-line px-4 py-3 text-left disabled:opacity-50"
              >
                <span className="block font-display uppercase font-bold text-white text-lg">
                  {isPartScored(match) ? "Wrong match?" : "Play another match first"}
                </span>
                <span className="block text-white/85 text-sm">This one goes back in the queue.</span>
              </button>
            )}
          </div>
        </div>
      )}

      {/* --- nothing to do on this court ------------------------------------ */}
      {!match && (
        <div className="flex-1 flex flex-col items-center justify-center text-center gap-4 py-10">
          <span className="opacity-25">
            <ClubMark size={54} />
          </span>
          {allPlayed ? (
            <>
              <h2 className="font-display uppercase text-xl">All matches are complete</h2>
              <p className="text-white/70 text-sm">The screens are waiting for the results presentation.</p>
              <Link href="/v3/ceremony" className="rounded-xl bg-gold text-court-bg font-display uppercase font-bold px-6 py-3">
                Go to the awards remote
              </Link>
            </>
          ) : view.unusedAllNight ? (
            <>
              <h2 className="font-display uppercase text-xl">{courtLabel} is not being used tonight</h2>
              <p className="text-white/70 text-sm">
                This format plays one round at a time, and tonight&rsquo;s field fills fewer courts than were picked at setup — so no
                match will ever be assigned here. The other courts have it covered.
              </p>
            </>
          ) : (
            <>
              <h2 className="font-display uppercase text-xl">No match on {courtLabel} yet</h2>
              <p className="text-white/70 text-sm">This console wakes up as soon as a match is assigned here.</p>
            </>
          )}
        </div>
      )}

      {!scoring && footerLinks}

      {/* --- confirm the match-winning point -------------------------------- */}
      {confirmWin && match && (
        <div className="fixed inset-0 z-40 bg-black/85 flex items-center justify-center p-4">
          <div className="w-full max-w-sm rounded-3xl border border-gold/50 bg-court-panel p-6 land:p-4 text-center">
            <p className="text-4xl mb-3 land:hidden">🏁</p>
            <h3 className="font-display uppercase text-lg mb-1">This point wins the match</h3>
            <p className="text-gold font-display font-bold uppercase text-2xl mb-4 break-words">{confirmWin.winnerName}</p>
            <div className="flex flex-col gap-2">
              <button
                onClick={() => {
                  const slot = confirmWin.slot;
                  setConfirmWin(null);
                  scoreNow(slot, match);
                }}
                className="rounded-xl bg-gold text-court-bg font-display uppercase font-bold py-4"
              >
                Confirm — end the match
              </button>
              <button
                onClick={() => setConfirmWin(null)}
                className="rounded-xl border border-court-line py-3 font-display uppercase text-white/85"
              >
                Cancel
              </button>
            </div>
          </div>
        </div>
      )}

      {eventOpen && <EventSheet highlight={match} onClose={() => setEventOpen(false)} />}

      {lineupOpen && (
        <LineupBoard
          courtId={courtId}
          onClose={() => setLineupOpen(false)}
          onChanged={() => {
            // The pad counts the next tap on from what it last showed, and a
            // score that has just been wiped is not that.
            liveStateRef.current = null;
          }}
        />
      )}

      {scoreFor && (
        <ScoreSheet
          match={scoreFor}
          onClose={() => setScoreFor(null)}
          onSaved={() => {
            liveStateRef.current = null;
            setScoreFor(null);
          }}
        />
      )}

      {moreOpen && match && (
        <Sheet title={courtLabel} onClose={() => setMoreOpen(false)}>
          <Choice
            label="Play a different match here"
            detail="This one goes back in the queue."
            disabled={!canSwapOut(match)}
            onClick={() => {
              setMoreOpen(false);
              setSwapOpen(true);
            }}
          />
          <Choice
            label="End the match early"
            detail="A retirement, an injury or a walkover."
            onClick={() => {
              setMoreOpen(false);
              setRetireSlot(null);
              setRetireOpen(true);
            }}
          />
          <Choice
            label="Standings, next matches and results"
            onClick={() => {
              setMoreOpen(false);
              setEventOpen(true);
            }}
          />
          {footerLinks}
        </Sheet>
      )}

      {/* --- retirement / walkover ------------------------------------------ */}
      {swapOpen && match && (
        <SwapMatchSheet
          courtId={courtId}
          outgoing={match}
          matches={snapshot.matches}
          busy={busy}
          retrying={swapRetrying}
          format={snapshot.tournament.format}
          discipline={snapshot.tournament.discipline}
          onPick={swapIn}
          onClose={() => setSwapOpen(false)}
        />
      )}

      {retireOpen && match && (
        <div className="fixed inset-0 z-40 bg-black/80 overflow-y-auto">
         <div className="min-h-full flex items-end sm:items-center justify-center p-4">
          <div className="w-full max-w-sm rounded-3xl border border-court-line bg-court-panel p-6">
            <h3 className="font-display uppercase text-lg mb-3">End the match early</h3>
            <p className="text-white/70 text-sm mb-3">Who takes the win?</p>
            <div className="flex flex-col gap-2 mb-4">
              {([1, 2] as const).map((slot) => {
                const player = slot === 1 ? match.player1 : match.player2;
                return (
                  <button
                    key={slot}
                    onClick={() => setRetireSlot(slot)}
                    className={`rounded-xl border py-3 font-display uppercase ${
                      retireSlot === slot ? "border-gold bg-gold/10 text-gold" : "border-court-line text-white/70"
                    }`}
                  >
                    {player?.name ?? "TBD"}
                  </button>
                );
              })}
            </div>
            <input
              value={retireReason}
              onChange={(e) => setRetireReason(e.target.value)}
              placeholder="Reason (retired, walkover…)"
              className="w-full bg-court-panel2 border border-court-line rounded-xl px-4 py-3 mb-4 outline-none focus:ring-2 ring-gold/50"
            />
            <div className="flex flex-col gap-2">
              <button
                onClick={retire}
                disabled={!retireSlot || busy}
                className="rounded-xl bg-gold text-court-bg font-display uppercase font-bold py-4 disabled:opacity-40"
              >
                {courtRetrying ? "Reconnecting…" : "End match"}
              </button>
              <button
                onClick={() => setRetireOpen(false)}
                className="rounded-xl border border-court-line py-3 font-display uppercase text-white/85"
              >
                Cancel
              </button>
            </div>
          </div>
         </div>
        </div>
      )}
    </main>
  );
}

export default function CoachCourtPage() {
  const params = useParams<{ courtId: string }>();
  const courtId = Number(params.courtId);

  if (!Number.isInteger(courtId)) {
    return (
      <div className="min-h-screen flex items-center justify-center text-white/80">
        Bad court in the URL — try <span className="text-gold ml-1">/v3/coach/2</span>
      </div>
    );
  }

  return (
    <V3Gate>
      <CoachConsole courtId={courtId} />
    </V3Gate>
  );
}
