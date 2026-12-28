import Link from "next/link";
import { ClubMark } from "@/components/shared/ClubLogo";
import StandingsList from "@/components/v3/StandingsList";
import { formatName } from "@/lib/bracket/formats";
import { formatMatchScoreLine } from "@/lib/scoring/format";
import type { MatchDTO } from "@/lib/types";

/**
 * A rotating evening, round by round.
 *
 * The bracket and the draw sheet were built for the sixteen-player compass, and
 * showed its Gold and Silver draws, empty, to anybody who followed the link
 * during an americano. There is no bracket to draw there: there are rounds.
 */
export default function RoundsPage({
  matches,
  tournament,
  progress,
}: {
  matches: MatchDTO[];
  tournament: { format: string; tiebreakMode?: string };
  progress: { completed: number; total: number };
}) {
  const rounds = new Map<number, MatchDTO[]>();
  for (const m of [...matches].sort((a, b) => a.round - b.round || a.posIndex - b.posIndex)) {
    rounds.set(m.round, [...(rounds.get(m.round) ?? []), m]);
  }
  return (
    <main className="min-h-[100svh] clear-sides pt-4 max-w-5xl mx-auto w-full flex flex-col gap-6 clear-band">
      <header className="flex items-center gap-3">
        <ClubMark size={40} />
        <div className="flex-1 min-w-0">
          <h1 className="font-display uppercase font-bold text-2xl leading-none">{formatName(tournament.format)}</h1>
          <p className="text-white/85 text-sm mt-1">
            {progress.completed} of {progress.total} matches played
          </p>
        </div>
        <Link href="/" className="shrink-0 rounded-xl border border-white/30 min-h-[2.75rem] px-4 flex items-center font-display uppercase text-sm">
          Home
        </Link>
      </header>

      {[...rounds].map(([round, games]) => (
        <section key={round}>
          <h2 className="font-display uppercase text-gold text-lg mb-2">{games[0].roundName}</h2>
          <div className="grid gap-2 sm:grid-cols-2 land:grid-cols-2">
            {games.map((m) => (
              <div key={m.id} className="rounded-2xl border border-court-line bg-court-panel px-4 py-3 flex items-center gap-3">
                <div className="flex-1 min-w-0 font-display uppercase text-lg leading-tight">
                  {[m.player1, m.player2].map((p, i) => (
                    <p key={i} className={`break-words ${m.winnerId && p?.id === m.winnerId ? "text-gold font-bold" : "text-white/90"}`}>
                      {p?.name ?? "TBD"}
                    </p>
                  ))}
                </div>
                <p className={`shrink-0 text-right font-display uppercase tabular-nums ${m.status === "completed" ? "text-xl" : "text-sm text-white/85"} ${m.status === "in_progress" ? "text-live" : ""}`}>
                  {m.status === "completed"
                    ? m.forcedEnd
                      ? m.forcedEndReason ?? "Walkover"
                      : formatMatchScoreLine(m)
                    : m.status === "in_progress"
                      ? "Live"
                      : m.courtId
                        ? `Court ${m.courtId}`
                        : ""}
                </p>
              </div>
            ))}
          </div>
        </section>
      ))}

      <section>
        <h2 className="font-display uppercase text-lg mb-1">Standings</h2>
        <StandingsList matches={matches} tournament={tournament} />
      </section>
    </main>
  );
}
