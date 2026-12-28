"use client";

import { motion } from "framer-motion";
import { gamesPerSetOf, isPointsRace, matchFormatLabel, raceTargetOf, type MatchDTO } from "@/lib/types";
import V3Gate from "@/components/v3/V3Gate";
import CeremonyScreen from "@/components/v3/CeremonyScreen";
import V3Standings from "@/components/v3/V3Standings";
import ClubLogo from "@/components/shared/ClubLogo";
import PhoneBoard from "@/components/v3/PhoneBoard";
import PlayerQr from "@/components/v3/PlayerQr";
import { BRACKET_STYLE } from "@/lib/bracketStyle";
import { useNow } from "@/components/v3/useNow";
import { useWakeLock } from "@/components/v3/useWakeLock";
import { useV3Store } from "@/store/useV3Store";
import { buildVenueView, formatDuration, OVERDUE_MS, type CourtCard } from "@/lib/v3/venue";
import { nowColumns, type ScoreColumn } from "@/lib/v3/scoreColumns";
import { serveInfo } from "@/lib/scoring/serve";
import { Ball } from "@/components/v3/ServeIndicator";

/** ClubLogo already prints the club name, so the headline says what is being played. */
function formatLabel(t: {
  tiebreakMode: string;
  raceTarget?: number;
  bestOfSets?: number;
  gamesPerSet?: number;
  goldenPoint?: boolean;
}): string {
  if (t.tiebreakMode === "race-to-16" || t.tiebreakMode === "race-to-9") return matchFormatLabel(1, t);
  // Set play: say the set length whenever it is not the six a spectator assumes.
  // A finished 4-1 on a court column reads as an abandoned six-game set unless
  // the wall has already said the sets are first to four. `matchFormatLabel` is
  // the one place that sentence is written, and it also knows not to promise a
  // match tiebreak in a best of one, where there is no decider to replace.
  // Anything the players need to know before they walk on: a set length that is
  // not the assumed six, or no deuce — which changes how every 40-40 is played.
  const games = gamesPerSetOf(t);
  if ((games !== 6 || t.goldenPoint) && t.bestOfSets) return matchFormatLabel(t.bestOfSets, t);
  if (t.tiebreakMode === "match-tiebreak") return (t.bestOfSets ?? 3) >= 3 ? "Match tiebreak" : "Live scores";
  if (t.tiebreakMode === "advantage") return "Advantage sets";
  return "Live scores";
}

/**
 * Type sizes for a court card, from the room the card really has.
 *
 * The score sizes are shares of the card's own body (`cqw`, `cqh`), not of the
 * screen. Shares of the screen were right until something else took a share of
 * it: the strip that calls for missing players takes a tenth of the height, and
 * the second name was then printed over the line below it.
 */
const SIZE = {
  // A single entrant on one line, and each half of a pair, stacked.
  name: "min(11cqw, 32cqh)",
  pair: "min(9.5cqw, 19.5cqh)",
  // Sets, games and points.
  digit: "min(12cqw, 37cqh)",
  // The one number in a points race.
  race: "min(24cqw, 45cqh)",
  // The words above the numbers.
  column: "min(4.2cqw, 10cqh)",
  serve: "min(5cqw, 14cqh)",
  label: "clamp(0.9rem, min(2.1vw, 3.6vh), 2.6rem)",
  small: "clamp(0.7rem, min(1.25vw, 2.2vh), 1.5rem)",
  pill: "clamp(0.65rem, min(1.15vw, 2vh), 1.35rem)",
};

/**
 * The two names on a side.
 *
 * A pair is always stacked, one name per line: the board's columns are a third
 * of the width a court TV has, and "HISHAM/CHAHD" squeezed on one line beside
 * a score was cut to "HISHAM..." — a card that no longer said who was playing.
 * Two shorter lines are read from across a room; one truncated one is not.
 */
function SideName({ match, slot, tone }: { match: MatchDTO; slot: 1 | 2; tone: string }) {
  const player = slot === 1 ? match.player1 : match.player2;
  const members = slot === 1 ? match.player1Members : match.player2Members;
  const name = player?.name ?? "TBD";
  const parts =
    members && members.length === 2
      ? members.map((m) => m.name)
      : name.split(/\s*[/&+]\s*/).map((x) => x.trim()).filter(Boolean);

  if (parts.length !== 2) {
    return (
      <p className={`flex-1 min-w-0 truncate font-display uppercase font-bold tracking-tight ${tone}`} style={{ fontSize: SIZE.name, lineHeight: 1 }}>
        {name}
      </p>
    );
  }
  return (
    <div className="flex-1 min-w-0">
      {parts.map((part, i) => (
        <p key={i} className={`truncate font-display uppercase font-bold tracking-tight ${tone}`} style={{ fontSize: SIZE.pair, lineHeight: 1.05 }}>
          {part}
        </p>
      ))}
    </div>
  );
}

/** One row of the card: who, whether they are serving, and their side of the score. */
/** Every column is the same width on both rows and on the line of words above them. */
const columnEms = (c: ScoreColumn) => (c.kind === "points" ? 1.9 : c.kind === "past" ? 1.05 : 1.35);

function SideRow({
  match,
  slot,
  leading,
  live,
  race,
  columns,
}: {
  match: MatchDTO;
  slot: 1 | 2;
  leading: boolean;
  live: boolean;
  race: boolean;
  columns: ScoreColumn[];
}) {
  const i = slot - 1;
  const st = match.state;
  const finished = match.status === "completed";
  const player = slot === 1 ? match.player1 : match.player2;
  const won = finished && !!match.winnerId && player?.id === match.winnerId;
  const serve = serveInfo(st);
  const serving = live && !finished && serve?.slot === slot;
  const tone = won || (live && leading) ? "text-gold" : finished ? "text-white/70" : "text-white";

  let cells: React.ReactNode;
  if (race) {
    // A race is one number. Finished, it is the number that was reached.
    const value = finished && st.completedSets[0]?.tiebreak ? st.completedSets[0].tiebreak[i] : st.currentGame?.display[i] ?? "0";
    const target = raceTargetOf(st.config);
    const pts = finished && st.completedSets[0]?.tiebreak ? st.completedSets[0].tiebreak[i] : st.currentGame?.points[i] ?? 0;
    cells = (
      <div className="flex flex-col items-end shrink-0">
        <motion.span
          key={`race-${slot}-${value}`}
          initial={{ scale: 0.6, opacity: 0.3 }}
          animate={{ scale: 1, opacity: 1 }}
          transition={{ type: "spring", bounce: 0.5, duration: 0.45 }}
          className={`v3-digits font-display font-bold ${won || (live && leading) ? "text-gold" : finished ? "text-white/70" : "text-white/90"}`}
          style={{ fontSize: SIZE.race, lineHeight: 0.9 }}
        >
          {value}
        </motion.span>
        {!finished && (
          <span className="h-[0.5vh] rounded-full bg-white/[0.08] overflow-hidden mt-[0.4vh]" style={{ width: "4.5em", fontSize: SIZE.small }}>
            <span className={`block h-full rounded-full transition-[width] duration-700 ${leading ? "bg-gold" : "bg-white/30"}`} style={{ width: `${Math.min(100, (pts / target) * 100)}%` }} />
          </span>
        )}
      </div>
    );
  } else {
    cells = (
      <div className="flex items-center shrink-0" style={{ fontSize: SIZE.digit }}>
        {columns.map((c) => (
          <span key={c.key} className="flex items-center justify-center" style={{ width: `${columnEms(c)}em` }}>
            {c.kind === "points" ? (
              <motion.span
                key={`pt-${slot}-${c.values[i]}-${st.totalPoints}`}
                initial={{ scale: 0.6, opacity: 0.3 }}
                animate={{ scale: 1, opacity: 1 }}
                transition={{ type: "spring", bounce: 0.55, duration: 0.4 }}
                className="v3-digits font-display font-bold text-pine-deep bg-gold rounded-[0.2em] text-center"
                style={{ fontSize: "0.92em", lineHeight: 1, padding: "0.08em 0.16em", minWidth: "1.5em" }}
              >
                {c.values[i]}
              </motion.span>
            ) : (
              <span
                className={`v3-digits font-display font-bold text-center ${won ? "text-gold" : finished ? "text-white/80" : "text-white"}`}
                style={{ fontSize: c.kind === "past" ? "0.8em" : "1em", lineHeight: 1 }}
              >
                {c.values[i]}
                {c.small && (
                  <sup className="text-white/75 font-normal" style={{ fontSize: "0.4em", marginLeft: "0.1em" }}>
                    {c.small[i]}
                  </sup>
                )}
              </span>
            )}
          </span>
        ))}
      </div>
    );
  }

  return (
    <div className="relative flex items-center gap-[1.5cqw] min-w-0 flex-1 min-h-0">
      <span className="shrink-0 flex items-center justify-center" style={{ width: "1.2em", fontSize: SIZE.serve }}>
        {serving ? <Ball size={26} spin /> : won ? <span className="text-gold" style={{ fontSize: "1.1em" }}>✓</span> : null}
      </span>
      <SideName match={match} slot={slot} tone={tone} />
      {cells}
    </div>
  );
}

/** What the corner of the card says about the court. */
function Status({ card }: { card: CourtCard }) {
  const base = "shrink-0 flex items-center gap-[0.5em] rounded-full border font-display font-bold uppercase tracking-[0.18em] px-[0.9em] py-[0.35em]";
  const style = { fontSize: SIZE.pill, lineHeight: 1 };
  if (card.onAir && card.match?.status !== "completed") {
    return (
      <span className={`${base} border-live/60 bg-live/15 text-live`} style={style}>
        <span className="w-[0.6em] h-[0.6em] rounded-full bg-live animate-pulse" /> Live
      </span>
    );
  }
  if (card.screen === "winner" || card.match?.status === "completed") {
    return (
      <span className={`${base} border-gold/50 bg-gold/10 text-gold`} style={style}>
        Final
      </span>
    );
  }
  if (card.match && card.waitingMs !== null && card.waitingMs > OVERDUE_MS) {
    return (
      <span className={`${base} border-gold/70 bg-gold/20 text-gold`} style={style}>
        <span className="w-[0.6em] h-[0.6em] rounded-full bg-gold animate-ping" /> Waiting {formatDuration(card.waitingMs)}
      </span>
    );
  }
  if (card.match) {
    return (
      <span className={`${base} border-white/15 bg-white/[0.04] text-white/80`} style={style}>
        Next on
      </span>
    );
  }
  return null;
}

/** One court's column. They share the width evenly, so 2 or 6 both fill the wall. */
function BoardCourt({ card }: { card: CourtCard }) {
  const { match } = card;
  const style = match ? BRACKET_STYLE[match.bracket] : null;
  const live = card.onAir && match?.status !== "completed";
  const race = !!match && isPointsRace(match.state.config.tiebreakMode);

  const cols = match && !race ? nowColumns(match) : [];

  // Who is ahead, so the card can lean towards them the way the court TV does.
  let lead1 = false;
  let lead2 = false;
  if (match) {
    const [a, b] = match.state.setsWon;
    const [ga, gb] = match.state.currentSet?.games ?? [0, 0];
    const [pa, pb] = match.state.currentGame?.points ?? [0, 0];
    lead1 = a > b || (a === b && (ga > gb || (ga === gb && pa > pb)));
    lead2 = b > a || (a === b && (gb > ga || (ga === gb && pb > pa)));
  }

  return (
    <motion.div
      layout
      className={`relative flex-1 min-w-0 rounded-[1.4vw] border flex flex-col overflow-hidden ${
        live
          ? "border-live/60 bg-court-panel shadow-[0_0_50px_rgba(255,90,95,0.14),inset_0_1px_0_rgba(255,255,255,0.06)]"
          : "border-white/10 bg-court-panel/80 shadow-[inset_0_1px_0_rgba(255,255,255,0.05)]"
      }`}
    >
      {/* the draw's colour, as a wash along the top of the card */}
      {style && <div className={`absolute inset-x-0 top-0 h-[40%] opacity-[0.07] pointer-events-none bg-gradient-to-b ${style.solidBg.replace("bg-", "from-")} to-transparent`} />}
      {live && <div className="absolute inset-x-0 top-0 h-[0.35vh] bg-live" />}

      <div className="relative shrink-0 flex items-center justify-between gap-[0.8vw] px-[1.2vw] pt-[1.6vh] pb-[1vh]">
        <div className="min-w-0 flex items-baseline gap-[0.8vw]">
          <span className="font-display uppercase font-bold tracking-[0.06em] text-white shrink-0" style={{ fontSize: SIZE.label, lineHeight: 1 }}>
            {card.label}
          </span>
          {match && style && (
            <span className={`font-display uppercase tracking-[0.22em] truncate ${style.text}`} style={{ fontSize: SIZE.small }}>
              {match.roundName}
            </span>
          )}
        </div>
        <Status card={card} />
      </div>

      <div className="relative flex-1 min-h-0 mx-[1.2vw] [container-type:size]">
        <div className="h-full flex flex-col justify-center">
        {match ? (
          <>
            {cols.length > 0 && (
              // The words over the numbers. Each is as wide as its column,
              // which is measured in the digits' own size.
              <div className="flex justify-end" style={{ fontSize: SIZE.digit, lineHeight: 0 }}>
                {cols.map((c) => (
                  <span key={c.key} className="flex justify-center" style={{ width: `${columnEms(c)}em` }}>
                    <span
                      className={`font-display uppercase font-semibold whitespace-nowrap ${c.kind === "points" ? "text-gold" : "text-white/85"}`}
                      style={{ fontSize: SIZE.column, lineHeight: 1.1 }}
                    >
                      {c.label}
                    </span>
                  </span>
                ))}
              </div>
            )}
            <SideRow match={match} slot={1} leading={lead1} live={live} race={race} columns={cols} />
            <div className="h-px bg-white/[0.12]" />
            <SideRow match={match} slot={2} leading={lead2} live={live} race={race} columns={cols} />
          </>
        ) : (
          <div className="flex flex-col items-center gap-[0.8vh] text-center">
            <p className="font-display uppercase tracking-[0.2em] text-white/65" style={{ fontSize: SIZE.label }}>
              {card.screen === "final" || card.screen === "waiting" ? "Play complete" : "Court free"}
            </p>
          </div>
        )}
        </div>
      </div>

      <div className="relative shrink-0 px-[1.2vw] py-[1vh] border-t border-white/[0.07] flex items-center justify-between gap-[0.8vw] bg-black/20">
        <p className="min-w-0 truncate" style={{ fontSize: SIZE.small }}>
          {card.upcoming ? (
            <>
              <span className="font-display uppercase tracking-[0.2em] text-gold/85 mr-[0.6em]">Next</span>
              <span className="text-white/80">
                {card.upcoming.player1?.name ?? "TBD"} <span className="text-white/55">v</span> {card.upcoming.player2?.name ?? "TBD"}
              </span>
            </>
          ) : (
            <span className="text-white/55">&nbsp;</span>
          )}
        </p>
        {card.elapsedMs !== null && (
          <span className="shrink-0 font-display tabular-nums text-white/80" style={{ fontSize: SIZE.small }}>
            {formatDuration(card.elapsedMs)}
          </span>
        )}
      </div>
    </motion.div>
  );
}

/** The wall clock, for the people who keep asking what time the final is. */
function Clock({ now }: { now: number | null }) {
  if (!now) return null;
  const d = new Date(now);
  return (
    <p className="font-display tabular-nums text-white/70" style={{ fontSize: "clamp(1rem, 2.2vw, 2.4rem)", lineHeight: 1 }}>
      {String(d.getHours()).padStart(2, "0")}
      <span className="text-white/65 animate-pulse">:</span>
      {String(d.getMinutes()).padStart(2, "0")}
    </p>
  );
}

/**
 * The board for the lobby or the entrance wall.
 *
 * Every court screen shows one court by design — a player walking on should see
 * their own name, not a grid. This is the opposite screen: everything at once,
 * for the people who are not on a court yet. It joins the awards presentation
 * when that starts, so the room doesn't have one screen out of step during the
 * only moment the whole venue is watching together.
 */
function Board() {
  const snapshot = useV3Store((s) => s.snapshot)!;
  const now = useNow();
  const venue = buildVenueView(snapshot, now ?? 0);

  if (venue.ceremonyRunning) {
    return <CeremonyScreen ceremony={snapshot.v2.ceremony} />;
  }

  // Against the evening's scheduled size, not the rows drawn so far — a format
  // that builds each round as the last one finishes would otherwise read about
  // half done all night and jump to full at the end.
  const evening = venue.progress.scheduled ?? venue.progress.total;
  const pct = evening ? Math.round((venue.progress.completed / evening) * 100) : 0;
  const liveCount = venue.courts.filter((c) => c.onAir && c.match?.status !== "completed").length;

  return (
    <>
    <div className="hidden phone:block">
      <PhoneBoard snapshot={snapshot} venue={venue} />
    </div>
    <div className="h-screen w-screen overflow-hidden flex phone:hidden flex-col bg-court-bg relative">
      <div className="absolute inset-0 v3-stage-light pointer-events-none" />

      <header className="relative shrink-0 flex items-center justify-between gap-[2vw] px-[2.5vw] py-[1.6vh] border-b border-white/10 bg-gradient-to-r from-white/[0.03] to-transparent">
        <div className="flex items-center gap-[1.6vw] min-w-0">
          <ClubLogo size={46} />
          <div className="w-px h-[5vh] bg-white/10 shrink-0" />
          <div className="min-w-0">
            <p className="font-display uppercase tracking-[0.35em] text-gold/85 flex items-center gap-[0.6em]" style={{ fontSize: "clamp(0.75rem, 1.32vw, 1.4rem)" }}>
              {liveCount > 0 ? (
                <>
                  <span className="w-[0.6em] h-[0.6em] rounded-full bg-live animate-pulse" />
                  {liveCount} {liveCount === 1 ? "court" : "courts"} live
                </>
              ) : (
                "Tonight"
              )}
            </p>
            <h1 className="font-display uppercase font-bold truncate" style={{ fontSize: "clamp(1.1rem, 2.4vw, 2.6rem)", lineHeight: 1.1 }}>
              {formatLabel(snapshot.tournament)}
            </h1>
          </div>
        </div>

        <div className="shrink-0 flex items-center gap-[2vw]">
          <div className="flex items-center gap-[1.2vw]">
            <div className="text-right">
              <p className="font-display tabular-nums text-gold" style={{ fontSize: "clamp(0.9rem, 2vw, 2.2rem)", lineHeight: 1 }}>
                {venue.progress.completed}
                <span className="text-white/65">/{evening}</span>
              </p>
              <p className="font-display uppercase tracking-[0.25em] text-white/65" style={{ fontSize: "clamp(0.75rem, 1.16vw, 1.24rem)" }}>
                matches played
              </p>
            </div>
            <div className="w-[11vw] h-[0.8vh] rounded-full bg-white/10 overflow-hidden">
              <motion.div className="h-full bg-gold rounded-full" initial={false} animate={{ width: `${pct}%` }} transition={{ duration: 0.8 }} />
            </div>
          </div>
          <div className="w-px h-[5vh] bg-white/10" />
          <Clock now={now} />
          <div className="w-px h-[5vh] bg-white/10" />
          <PlayerQr />
        </div>
      </header>

      {/* Only ever on screen when a court is genuinely standing empty. Sized to
          be read from the far side of the room, because the person it is aimed
          at is the one who is not looking at it. */}
      {venue.callouts.length > 0 && (
        <motion.section
          // Opacity only. Animating the height of a flex child leaves framer
          // measuring a strip whose text is sized in viewport units, and it
          // settles on a few clipped pixels — which is the one thing this must
          // never be, since it exists to be read across a room.
          initial={{ opacity: 0 }}
          animate={{ opacity: 1 }}
          className="relative shrink-0 border-b-2 border-gold/70 bg-gradient-to-r from-gold/25 via-gold/10 to-gold/5 px-[2.5vw] py-[1.2vh] flex flex-col gap-[0.6vh]"
        >
          {venue.callouts.map((call) => (
            <div key={call.courtId} className="flex items-center gap-[1.5vw] min-w-0">
              <span className="shrink-0 w-[0.8vw] h-[0.8vw] rounded-full bg-gold animate-ping" />
              <span className="font-display uppercase font-bold text-gold shrink-0 tracking-[0.12em]" style={{ fontSize: "clamp(0.9rem, min(2.1vw, 4vh), 2.5rem)", lineHeight: 1.1 }}>
                {call.courtLabel} needs
              </span>
              <span className="font-display uppercase font-bold truncate min-w-0 text-white" style={{ fontSize: "clamp(0.9rem, min(2.1vw, 4vh), 2.5rem)", lineHeight: 1.1 }}>
                {call.names.join(" · ")}
              </span>
              <span className="ml-auto shrink-0 font-display uppercase tracking-[0.15em] tabular-nums text-gold" style={{ fontSize: "clamp(0.75rem, 1.42vw, 1.55rem)" }}>
                waiting {formatDuration(call.waitingMs)}
              </span>
            </div>
          ))}
        </motion.section>
      )}

      <main className="relative flex-1 min-h-0 flex gap-[1.4vw] px-[2.5vw] pt-[1.8vh] pb-[1.4vh]">
        {venue.courts.map((card) => (
          <BoardCourt key={card.courtId} card={card} />
        ))}
        {venue.courts.length === 0 && (
          <p className="m-auto text-white/65 font-display uppercase">No courts configured</p>
        )}
      </main>

      {/* The standings strip has to be tall enough for a row somebody can read
          from across the room. At 26vh a full field came out at 9-11px, which
          is a picture of a table rather than a table. */}
      {/* The whole width, and enough height for every team of every group on
          one screen: the queue that used to sit beside it is on each court
          card's footer already, and the table is what people walk over to
          read. */}
      <section className="relative shrink-0 h-[40vh] px-[2.5vw] pb-[1.8vh] flex">
        <V3Standings
          matches={snapshot.matches}
          title="Standings"
          format={snapshot.tournament.format}
          tiebreakMode={snapshot.tournament.tiebreakMode}
        />
      </section>
    </div>
    </>
  );
}

export default function BoardPage() {
  // Outside the gate, so the board stays awake while it is still connecting
  // and while it is showing an empty venue between events.
  useWakeLock();

  return (
    <V3Gate>
      <Board />
    </V3Gate>
  );
}
