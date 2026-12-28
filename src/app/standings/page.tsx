"use client";

import Link from "next/link";
import ConnectionGate from "@/components/shared/ConnectionGate";
import GroupChampion from "@/components/display/GroupChampion";
import { ClubMark } from "@/components/shared/ClubLogo";
import StandingsList from "@/components/v3/StandingsList";
import { formatName } from "@/lib/bracket/formats";
import { useCompassStore } from "@/store/useCompassStore";

function StandingsContent() {
  const snapshot = useCompassStore((s) => s.snapshot)!;
  const allPlayed = snapshot.progress.total > 0 && snapshot.progress.completed === snapshot.progress.total;

  return (
    <main className="min-h-[100svh] p-4 max-w-3xl mx-auto clear-band">
      <header className="flex items-center gap-3 mb-5 sticky top-0 bleed pb-3 clear-notch z-10">
        <Link href="/" aria-label="Home" className="text-white text-3xl leading-none w-11 h-11 -ml-2 flex items-center justify-center">
          ‹
        </Link>
        <ClubMark size={34} />
        <div>
          <h1 className="font-display text-2xl uppercase font-bold leading-none">{allPlayed ? "Final standings" : "Standings"}</h1>
          <p className="text-white/85 text-sm mt-1">{formatName(snapshot.tournament.format)}</p>
        </div>
      </header>
      {/* One champion is what a round robin has. A team event has a side, and a
          two-group evening has two, and the table says so. */}
      {allPlayed && snapshot.tournament.format === "round-robin" && (
        <div className="mb-6 rounded-2xl border border-gold/40 bg-gold/5 py-8">
          <GroupChampion matches={snapshot.matches} />
        </div>
      )}
      <div className="flex flex-col gap-4">
        <StandingsList matches={snapshot.matches} tournament={snapshot.tournament} />
      </div>
    </main>
  );
}

export default function StandingsPage() {
  return (
    <ConnectionGate>
      <StandingsContent />
    </ConnectionGate>
  );
}
