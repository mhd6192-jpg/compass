import Link from "next/link";
import { ClubMark } from "@/components/shared/ClubLogo";
import { formatName } from "@/lib/bracket/formats";
import { formatDuration, type VenueView } from "@/lib/v3/venue";
import type { V2Snapshot } from "@/store/useV3Store";
import CourtScore from "./CourtScore";
import StandingsList from "./StandingsList";

/**
 * Every court, on a phone.
 *
 * The wall board is laid out in shares of a television, and a player who tapped
 * "See every court" got that same picture on a phone: a header printed over
 * itself and numbers six pixels high. The same facts, in a page that scrolls.
 */
export default function PhoneBoard({ snapshot, venue }: { snapshot: V2Snapshot; venue: VenueView }) {
  return (
    <main className="min-h-[100svh] bg-court-bg clear-sides pt-3 clear-band flex flex-col gap-4">
      <header className="flex items-center gap-3">
        <ClubMark size={36} />
        <div className="flex-1 min-w-0">
          <h1 className="font-display uppercase font-bold text-2xl leading-none">{formatName(snapshot.tournament.format)}</h1>
          <p className="text-white/85 text-sm mt-1">
            {venue.progress.completed} of {venue.progress.scheduled ?? venue.progress.total} matches played
          </p>
        </div>
        <Link href="/v3/player" className="shrink-0 rounded-xl border border-white/30 min-h-[2.75rem] px-4 flex items-center font-display uppercase text-sm">
          My card
        </Link>
      </header>

      <section className="grid gap-3 land:grid-cols-2">
        {venue.courts.map((card) => {
          const live = card.onAir && card.match?.status !== "completed";
          return (
            <div key={card.courtId} className={`rounded-2xl border bg-court-panel p-4 flex flex-col gap-2 ${live ? "border-live/50" : "border-court-line"}`}>
              <p className="flex items-center justify-between gap-3">
                <span className="font-display uppercase font-bold text-xl">{card.label}</span>
                <span className={`font-display uppercase text-sm ${live ? "text-live" : "text-white/85"}`}>
                  {live ? "Live" : card.match?.status === "completed" ? "Finished" : card.match ? "Next on" : "Free"}
                  {live && card.elapsedMs !== null ? ` · ${formatDuration(card.elapsedMs)}` : ""}
                </span>
              </p>
              {card.match && <CourtScore match={card.match} live={live} />}
              {card.upcoming && (
                <p className="text-white/85 text-sm leading-snug border-t border-court-line pt-2">
                  <span className="text-gold">Then</span> {card.upcoming.player1?.name ?? "TBD"} v {card.upcoming.player2?.name ?? "TBD"}
                </p>
              )}
            </div>
          );
        })}
      </section>

      <section>
        <h2 className="font-display uppercase text-lg mb-1">Standings</h2>
        <StandingsList matches={snapshot.matches} tournament={snapshot.tournament} />
      </section>
    </main>
  );
}
