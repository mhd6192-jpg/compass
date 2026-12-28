"use client";

import { motion } from "framer-motion";
import V3Standings from "./V3Standings";
import IdleSpotlight from "./IdleSpotlight";
import ClubLogo, { ClubMark } from "@/components/shared/ClubLogo";
import { BRACKET_STYLE } from "@/lib/bracketStyle";
import { peopleInEntry } from "@/lib/bracket/entrants";
import type { MatchDTO, PlayerDTO } from "@/lib/types";

/**
 * One side of the next match, a name to a line.
 *
 * This is the screen that tells somebody it is their turn, and it used to cut a
 * pair off at "FERNANDA / ALEXAN…" — the second person never saw their name.
 * A pair takes two lines instead, and a long name wraps rather than ending in
 * dots.
 */
function NextNames({ player, members, right }: { player: PlayerDTO | null; members?: PlayerDTO[] | null; right?: boolean }) {
  const names = members?.length ? members.map((m) => m.name) : player ? peopleInEntry(player.name) : ["TBD"];
  const longest = Math.max(...names.map((n) => n.length));
  return (
    <div className={`flex-1 min-w-0 ${right ? "text-right" : ""}`}>
      {names.map((n) => (
        <p
          key={n}
          className="font-display font-bold uppercase text-white break-words"
          style={{ fontSize: longest > 18 ? "min(3.8vw, 7vh)" : "min(5vw, 9vh)", lineHeight: 1.1 }}
        >
          {n}
        </p>
      ))}
    </div>
  );
}

function UpcomingCard({
  courtLabel,
  match,
  unused,
}: {
  courtLabel: string;
  match: MatchDTO | null;
  /** This court plays nothing tonight — see `unusedAllNight` in lib/v2/stage. */
  unused: boolean;
}) {
  if (!match) {
    return (
      <div className="rounded-3xl border border-court-line bg-court-panel flex flex-col items-center justify-center gap-[1.5vh] py-[4vh]">
        <span className="opacity-25 v3-breathe">
          <ClubMark size={54} />
        </span>
        <p className="font-display uppercase tracking-[0.3em] text-white/70" style={{ fontSize: "clamp(0.84rem, 1.89vw, 1.89rem)" }}>
          {unused ? `${courtLabel} is not in tonight's rotation` : `${courtLabel} — awaiting the next match`}
        </p>
        {unused && (
          <p className="text-white/65 text-center max-w-[70%]" style={{ fontSize: "clamp(0.75rem, 1.49vw, 1.49rem)" }}>
            The field fills fewer courts than were picked at setup, so every match is on the others.
          </p>
        )}
      </div>
    );
  }

  const style = BRACKET_STYLE[match.bracket];

  return (
    <motion.div
      key={match.id}
      initial={{ opacity: 0, y: 16 }}
      animate={{ opacity: 1, y: 0 }}
      transition={{ duration: 0.5 }}
      className={`relative overflow-hidden rounded-3xl border-2 bg-court-panel px-[3vw] py-[2vh] ${style.border}`}
    >
      <span className={`absolute left-0 top-0 bottom-0 w-[0.5vw] ${style.solidBg}`} />

      <div className="flex items-center justify-between gap-[2vw] mb-[1vh]">
        <p className="font-display uppercase font-bold tracking-wide text-gold" style={{ fontSize: "clamp(1rem, 2.6vw, 3rem)" }}>
          Next on {courtLabel}
        </p>
        <p className={`font-display uppercase tracking-wide ${style.text}`} style={{ fontSize: "clamp(0.78rem, 1.76vw, 1.89rem)" }}>
          {match.roundName}
        </p>
      </div>

      <div className="flex items-center gap-[2vw]">
        <NextNames player={match.player1} members={match.player1Members} right />
        <span
          className="font-display uppercase text-gold/85 shrink-0"
          style={{ fontSize: "clamp(0.9rem, 2.2vw, 2.4rem)" }}
        >
          v
        </span>
        <NextNames player={match.player2} members={match.player2Members} />
      </div>
    </motion.div>
  );
}

/**
 * What a court's TV shows between matches: the match this court plays next,
 * then the standings underneath. Deliberately only this court's fixture —
 * players walking on look up and see their own name, not a venue-wide grid.
 */
export default function CourtIdleScreen({
  courtLabel,
  upcoming,
  onDeck,
  matches,
  format,
  tiebreakMode,
  discipline,
  progress,
  unused = false,
}: {
  courtLabel: string;
  upcoming: MatchDTO | null;
  onDeck: MatchDTO | null;
  matches: MatchDTO[];
  format?: string;
  /** Whether the tally is points (a race) or games (set play). */
  tiebreakMode?: string;
  /** Singles or doubles — decides what the screen calls an entrant. */
  discipline?: string;
  progress: { completed: number; total: number };
  /** True when this court gets no match all evening, not merely none right now. */
  unused?: boolean;
}) {
  return (
    <div className="h-screen w-screen overflow-hidden flex flex-col bg-court-bg">
      <header className="shrink-0 flex items-center justify-between px-[3vw] py-[2vh] border-b border-white/5">
        <ClubLogo size={44} />
        <div className="text-right">
          <p className="font-display uppercase font-bold tracking-wide text-gold leading-none" style={{ fontSize: "clamp(1.25rem, 3vw, 3.4rem)" }}>
            {courtLabel}
          </p>
          <p className="text-white/70" style={{ fontSize: "clamp(0.78rem, 1.62vw, 1.62rem)" }}>
            {progress.completed} of {progress.total} matches played
          </p>
        </div>
      </header>

      <main className="flex-1 min-h-0 flex flex-col gap-[2vh] px-[3vw] py-[2vh]">
        <div className="shrink-0">
          <UpcomingCard courtLabel={courtLabel} match={upcoming} unused={unused} />
          {onDeck && (
            <p className="mt-[1.2vh] text-white/85 truncate" style={{ fontSize: "clamp(0.9rem, 2vw, 2.2rem)" }}>
              <span className="font-display uppercase tracking-wide text-gold mr-[1vw]">Then</span>
              {onDeck.player1?.name ?? "TBD"} v {onDeck.player2?.name ?? "TBD"}
            </p>
          )}
        </div>

        {/* Standings keep the floor; the spotlight takes a third so a court that
            sits idle for half an hour still has something to look at. */}
        <div className="flex-1 min-h-0 flex gap-[1.5vw]">
          <div className="flex-1 min-w-0 flex">
            <V3Standings matches={matches} title="Standings" format={format} tiebreakMode={tiebreakMode} />
          </div>
          <div className="w-[26%] shrink-0 flex">
            <div className="flex-1 min-w-0 flex">
              <IdleSpotlight matches={matches} format={format} tiebreakMode={tiebreakMode} discipline={discipline} />
            </div>
          </div>
        </div>
      </main>
    </div>
  );
}
