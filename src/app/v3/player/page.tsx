"use client";

import Link from "next/link";
import { motion } from "framer-motion";
import V3Gate from "@/components/v3/V3Gate";
import ClubLogo, { ClubMark } from "@/components/shared/ClubLogo";
import BracketBadge from "@/components/shared/BracketBadge";
import { Ball } from "@/components/v3/ServeIndicator";
import { useV3Store } from "@/store/useV3Store";
import { useV3PlayerStore } from "@/store/useV3PlayerStore";
import { buildPlayerView, opponentOf, ordinal, partnerOf, sideOf, teamsIn, type PlayerStatus, type PlayerView } from "@/lib/v3/player";
import { scoreColumns } from "@/lib/v3/scoreColumns";
import { formatMatchScoreLine } from "@/lib/scoring/format";
import { entrantWord, entrantWordCap, tallyUnit, type MatchDTO, type PlayerDTO } from "@/lib/types";

/**
 * The list somebody picks themselves out of.
 *
 * The question has to use the word the event uses. A singles draw and an
 * americano both enter people, and asking one of them "which team are you?"
 * reads as a different app than the one they are standing in.
 */
function TeamPicker({
  teams,
  entrant,
  entrants,
  onPick,
}: {
  teams: PlayerDTO[];
  entrant: string;
  entrants: string;
  onPick: (id: string) => void;
}) {
  return (
    <main className="min-h-[100svh] flex flex-col gap-5 py-5 clear-sides max-w-3xl mx-auto w-full">
      <div className="flex flex-col items-center gap-3 text-center mt-8 land:mt-0">
        <ClubLogo size={48} />
        <div>
          <h1 className="font-display uppercase font-bold text-2xl">Which {entrant} are you?</h1>
        </div>
        <p className="text-white/85 text-base">Pick once — this phone will remember you.</p>
      </div>

      <div className="grid gap-2 sm:grid-cols-2 land:grid-cols-3">
        {teams.map((t) => (
          <button
            key={t.id}
            onClick={() => onPick(t.id)}
            className="rounded-2xl border border-court-line bg-court-panel px-4 py-4 text-left font-display uppercase font-bold text-xl leading-tight active:border-gold"
          >
            {t.name}
          </button>
        ))}
        {teams.length === 0 && <p className="text-white/70 text-sm text-center">No {entrants.toLowerCase()} in the draw yet.</p>}
      </div>
    </main>
  );
}

/** The one card that answers "when and where do I play". */
function NextUp({ status, teamId }: { status: PlayerStatus; teamId: string }) {
  if (status.kind === "done") {
    return (
      <div className="rounded-3xl border border-gold/50 bg-gold/10 p-6 text-center">
        <p className="text-4xl mb-2">🎉</p>
        <p className="font-display uppercase font-bold text-xl text-gold">All your matches are played</p>
        <p className="text-white/80 text-sm mt-2">Stay for the presentation — the results are announced on the court screens.</p>
      </div>
    );
  }

  const opponent = opponentOf(status.match, teamId);
  const vs = opponent?.name ?? "TBD";
  // Americano only. Who you are playing WITH changes every round and is the
  // first thing anyone wants off this screen — more than the opponents.
  const partner = partnerOf(status.match, teamId);

  if (status.kind === "playing") {
    // Via sideOf, not player1.id: that id names only the FIRST member of the
    // pair, so comparing against it hands the second-listed player their
    // opponents' score as their own.
    const onSide1 = sideOf(status.match, teamId) === 1;
    const [mine, theirs] = onSide1 ? [0, 1] : [1, 0];
    const columns = scoreColumns(status.match);
    return (
      <motion.div
        initial={{ opacity: 0, y: 12 }}
        animate={{ opacity: 1, y: 0 }}
        className="rounded-3xl border-2 border-live/60 bg-court-panel p-6"
      >
        <div className="flex items-center gap-2 mb-3">
          <span className="w-2 h-2 rounded-full bg-live animate-pulse" />
          <span className="font-display uppercase tracking-wide text-live text-base">You are on court now</span>
        </div>
        <p className="font-display uppercase font-bold text-5xl leading-none">Court {status.courtId}</p>
        {partner && (
          <p className="font-display uppercase text-gold text-xl mt-3">
            <span className="text-gold/85 text-sm mr-2">With</span>
            {partner.name}
          </p>
        )}
        <p className="font-display uppercase text-white text-xl leading-snug mt-1">v {vs}</p>
        {/* Named columns, not "1·3 (30)": the person reading this is a player on
            a changeover, not somebody who knows how the app writes a score. */}
        <table className="mt-4 font-display uppercase text-center">
          <thead>
            <tr className="text-white/85 text-sm">
              <th />
              {columns.map((c) => (
                <th key={c.key} className="font-medium px-3">{c.label}</th>
              ))}
            </tr>
          </thead>
          <tbody className="font-bold tabular-nums leading-tight">
            {([["You", mine, "text-gold"], ["Them", theirs, "text-white/90"]] as const).map(([who, side, tone]) => (
              <tr key={who} className={tone}>
                <th className="text-left text-base pr-2">{who}</th>
                {columns.map((c) => (
                  <td key={c.key} className="px-3 text-4xl">{c.values[side]}</td>
                ))}
              </tr>
            ))}
          </tbody>
        </table>
      </motion.div>
    );
  }

  if (status.kind === "called") {
    return (
      <motion.div
        initial={{ opacity: 0, y: 12 }}
        animate={{ opacity: 1, y: 0 }}
        className="rounded-3xl border-2 border-gold/60 bg-court-panel p-6"
      >
        <div className="flex items-center gap-2 mb-3">
          <Ball size={18} />
          <span className="font-display uppercase tracking-wide text-gold text-base">
            {status.queuedBehind ? "You are next on" : "You are up on"}
          </span>
        </div>
        <p className="font-display uppercase font-bold text-5xl leading-none">Court {status.courtId}</p>
        {partner && (
          <p className="font-display uppercase text-gold text-xl mt-3">
            <span className="text-gold/85 text-sm mr-2">With</span>
            {partner.name}
          </p>
        )}
        <p className="font-display uppercase text-white text-xl leading-snug mt-1">v {vs}</p>
        <p className="text-white/90 text-base mt-4">
          {status.queuedBehind
            ? "Head over — you play as soon as the current match finishes."
            : "Go to the court now, your coach is ready to start."}
        </p>
      </motion.div>
    );
  }

  if (status.kind === "blocked") {
    return (
      <div className="rounded-3xl border border-court-line bg-court-panel p-6">
        <p className="font-display uppercase text-white/85 text-base mb-3">Your next match</p>
        <p className="font-display uppercase font-bold text-2xl">{status.match.roundName}</p>
        <p className="text-white/70 text-sm mt-2">Waiting on an earlier result to know who you play.</p>
      </div>
    );
  }

  return (
    <div className="rounded-3xl border border-court-line bg-court-panel p-6">
      <p className="font-display uppercase text-white/85 text-base mb-3">Your next match</p>
      {partner && (
        <p className="font-display uppercase text-gold text-xl mb-1">
          <span className="text-gold/85 text-sm mr-2">With</span>
          {partner.name}
        </p>
      )}
      <p className="font-display uppercase font-bold text-2xl break-words">v {vs}</p>
      <p className="text-white/85 text-base mt-3">
        Waiting for a court — {status.onCourtNow} match{status.onCourtNow === 1 ? "" : "es"} being played, {status.waiting}{" "}
        waiting to be called.
      </p>
      <p className="text-white/80 text-sm mt-3">
        Courts are filled as they free up, giving the longest rest to whoever just played — so there is no fixed time.
        Keep an eye on this page.
      </p>
    </div>
  );
}

function ResultRow({ match, teamId }: { match: MatchDTO; teamId: string }) {
  // The same trap as the live score: winnerId names the winning SIDE, which is
  // that side's first member. Compared against a person it reads as a loss for
  // everyone who happened to be listed second, on matches they actually won.
  const side = sideOf(match, teamId);
  const won =
    match.winnerId !== null && side !== null && side === (match.winnerId === match.player1?.id ? 1 : 2);
  const opponent = opponentOf(match, teamId);
  return (
    <div className="flex items-center gap-3 rounded-xl border border-white/8 bg-white/[0.02] px-3 py-2.5">
      <span
        className={`shrink-0 w-6 h-6 rounded-lg grid place-items-center font-display font-bold text-xs ${
          won ? "bg-gold text-court-bg" : "bg-white/10 text-white/80"
        }`}
      >
        {won ? "W" : "L"}
      </span>
      <span className="flex-1 min-w-0 break-words text-white/90 text-base leading-snug">{opponent?.name ?? "TBD"}</span>
      <span className="shrink-0 max-w-[45%] text-right font-display text-white text-lg tabular-nums">
        {match.forcedEnd ? match.forcedEndReason ?? "Walkover" : formatMatchScoreLine(match)}
      </span>
    </div>
  );
}

function PlayerCard({
  view,
  tiebreakMode,
  onChange,
}: {
  view: PlayerView;
  /** Whether the tally is points (a race) or games (set play). */
  tiebreakMode?: string;
  onChange: () => void;
}) {
  const { team, row, position, tableSize, tableLabel } = view;
  // The board and the court screens already take this word from `tallyUnit`;
  // the card said "Points" whatever the event was scored in.
  const tally = tallyUnit(tiebreakMode).long;

  return (
    <main className="min-h-[100svh] py-4 clear-sides max-w-lg land:max-w-5xl mx-auto w-full flex flex-col gap-4 land:grid land:grid-cols-2 land:items-start">
      <header className="land:col-span-2 flex items-center justify-between gap-3 pt-2 land:pt-0">
        <div className="flex items-center gap-3 min-w-0">
          <ClubMark size={40} />
          <h1 className="min-w-0 font-display uppercase font-bold text-2xl leading-tight break-words">{team.name}</h1>
        </div>
        <button onClick={onChange} className="text-white/85 text-sm underline underline-offset-4 shrink-0 min-h-[2.75rem] px-1">
          Not you?
        </button>
      </header>

      <NextUp status={view.status} teamId={team.id} />

      {row && (
        <div className="rounded-2xl border border-court-line bg-court-panel p-4">
          <div className="flex items-baseline justify-between mb-3">
            <span className="font-display uppercase text-lg text-white">
              {tableLabel ? `${tableLabel} standing` : "Standing"}
            </span>
            {position && (
              <span className="font-display uppercase text-gold text-xl">
                {ordinal(position)} <span className="text-white/65">of {tableSize}</span>
              </span>
            )}
          </div>
          <div className="grid grid-cols-3 gap-2 text-center">
            {[
              { label: "Won", value: row.won },
              { label: "Lost", value: row.lost },
              { label: tally, value: row.pointsFor },
            ].map((s) => (
              <div key={s.label} className="rounded-xl bg-white/[0.03] py-2.5">
                <p className="font-display font-bold text-4xl leading-none tabular-nums">{s.value}</p>
                <p className="font-display text-white/85 text-sm uppercase mt-1">{s.label}</p>
              </div>
            ))}
          </div>
        </div>
      )}

      {view.played.length > 0 && (
        <section className="rounded-2xl border border-court-line bg-court-panel p-4">
          <h2 className="font-display uppercase text-lg text-white mb-3">Your results</h2>
          <div className="flex flex-col gap-2">
            {view.played.map((m) => (
              <ResultRow key={m.id} match={m} teamId={team.id} />
            ))}
          </div>
        </section>
      )}

      {view.upcoming.length > 1 && (
        <section className="rounded-2xl border border-court-line bg-court-panel p-4">
          <h2 className="font-display uppercase text-lg text-white mb-3">Still to play</h2>
          <div className="flex flex-col gap-2">
            {view.upcoming.slice(1).map((m) => {
              const mate = partnerOf(m, team.id);
              return (
                <div key={m.id} className="flex items-center gap-3">
                  <BracketBadge bracket={m.bracket} roundName={m.roundName} size="sm" />
                  <span className="flex-1 min-w-0 text-white/90 text-base leading-snug">
                    {mate && <span className="text-gold">with {mate.name} </span>}
                    <span className="text-white/70">v</span> {opponentOf(m, team.id)?.name ?? "TBD"}
                  </span>
                </div>
              );
            })}
          </div>
        </section>
      )}

      <div className="land:col-span-2 text-center clear-band">
        <Link href="/v3/board" className="inline-flex items-center min-h-[2.75rem] text-white/85 text-sm underline underline-offset-4">
          See every court
        </Link>
      </div>
    </main>
  );
}

/**
 * The page a player opens on their own phone.
 *
 * Deliberately read-only and PIN-free: it is meant to be scanned off a QR code
 * on the wall by anyone in the building, so it can show but never change. That
 * is also what makes it safe to leave on the big board all day.
 */
function PlayerScreen() {
  const snapshot = useV3Store((s) => s.snapshot)!;
  const teamId = useV3PlayerStore((s) => s.teamId);
  const setTeam = useV3PlayerStore((s) => s.setTeam);

  const teams = teamsIn(snapshot.matches);
  const team = teams.find((t) => t.id === teamId) ?? null;

  const { format, discipline } = snapshot.tournament;

  if (!team)
    return (
      <TeamPicker
        teams={teams}
        entrant={entrantWord(format, discipline)}
        entrants={entrantWordCap(format, discipline, true)}
        onPick={setTeam}
      />
    );

  return (
    <PlayerCard
      view={buildPlayerView(snapshot.matches, team, format)}
      tiebreakMode={snapshot.tournament.tiebreakMode}
      onChange={() => setTeam(null)}
    />
  );
}

export default function PlayerPage() {
  return (
    <V3Gate>
      <PlayerScreen />
    </V3Gate>
  );
}
