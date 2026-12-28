"use client";

import { useEffect } from "react";
import Link from "next/link";
import ClubLogo from "@/components/shared/ClubLogo";
import FreshnessNotice from "@/components/shared/FreshnessNotice";
import { formatName } from "@/lib/bracket/formats";
import { currentOnCourt } from "@/lib/v2/stage";
import { useV3Store } from "@/store/useV3Store";

/**
 * The one way in.
 *
 * There were three front pages, one per generation of the app, each leading only
 * to its own screens — so the way to fix a line-up was on a page the organiser
 * had no reason to open. This one is ordered by what somebody is here to do.
 *
 * It does not wait for the live connection, or for the newest tables. An
 * organiser with a bad signal still needs to be able to reach setup.
 */
function Big({ href, title, detail, strong = false }: { href: string; title: string; detail: string; strong?: boolean }) {
  return (
    <Link
      href={href}
      className={`rounded-2xl px-4 py-4 min-h-[6rem] flex flex-col justify-center ${
        strong ? "bg-gold text-court-bg" : "border border-gold/60 bg-court-panel2 text-white"
      }`}
    >
      <span className="font-display uppercase font-bold text-2xl leading-tight">{title}</span>
      <span className={`text-sm leading-snug mt-1 ${strong ? "text-court-bg/90" : "text-white/85"}`}>{detail}</span>
    </Link>
  );
}

function Small({ href, children }: { href: string; children: React.ReactNode }) {
  return (
    <Link
      href={href}
      className="rounded-xl border border-white/30 min-h-[3rem] px-3 py-2 flex items-center justify-center text-center font-display uppercase text-base leading-tight"
    >
      {children}
    </Link>
  );
}

const Heading = ({ children }: { children: React.ReactNode }) => (
  <h2 className="font-display uppercase text-lg text-white mb-2">{children}</h2>
);

export default function HomeScreen() {
  const connect = useV3Store((s) => s.connect);
  const snapshot = useV3Store((s) => s.snapshot);
  const lastSyncAt = useV3Store((s) => s.lastSyncAt);
  useEffect(() => connect(), [connect]);

  const running = !!snapshot && snapshot.tournament.status !== "setup";
  const courts = running ? snapshot.courts : [];

  return (
    <main className="min-h-[100svh] mx-auto w-full max-w-5xl clear-sides pt-4 flex flex-col gap-6 clear-band">
      <header className="flex items-center gap-4 land:pt-0 pt-2">
        <ClubLogo size={48} stacked={false} />
        <div className="min-w-0">
          <h1 className="font-display uppercase font-bold text-3xl leading-none">Compass</h1>
          <p className="text-white/85 text-base mt-1">
            {!snapshot
              ? "Connecting…"
              : running
                ? `${formatName(snapshot.tournament.format)}: ${snapshot.progress.completed} of ${snapshot.progress.scheduled ?? snapshot.progress.total} matches played`
                : "Nothing is running"}
          </p>
        </div>
      </header>

      <section className="grid grid-cols-2 sm:grid-cols-4 land:grid-cols-4 gap-3">
        {running ? (
          <>
            <Big strong href="/v3/coach" title="Score" detail="Pick your court and keep the score" />
            <Big strong href="/v3/control" title="Control room" detail="Every court, wrong players, change the draw" />
            <Big href="/social" title="Social" detail="Members and everybody who has been before" />
            <Big href="/setup" title="Setup" detail="End this draw and start another" />
          </>
        ) : (
          <>
            <Big strong href="/social" title="Social" detail="Pick tonight's players from the club's list" />
            <Big strong href="/setup" title="New draw" detail="Type the names, choose the draw, start" />
            <Big href="/players" title="Players" detail="Everybody's record so far" />
            <Big href="/history" title="Past events" detail="Results of earlier evenings" />
          </>
        )}
      </section>

      {courts.length > 0 && (
        <section>
          <Heading>Courts</Heading>
          <div className="grid gap-3 sm:grid-cols-2 land:grid-cols-2">
            {courts.map((court) => {
              const match = currentOnCourt(snapshot!.matches, court.id);
              return (
                <div key={court.id} className="rounded-2xl border border-court-line bg-court-panel p-4 flex flex-col gap-3">
                  <div>
                    <p className="font-display uppercase font-bold text-2xl leading-none">{court.label}</p>
                    <p className="text-white/90 text-base mt-1 break-words">
                      {match ? `${match.player1?.name ?? "TBD"} v ${match.player2?.name ?? "TBD"}` : "No match yet"}
                    </p>
                  </div>
                  <div className="grid grid-cols-2 gap-2 mt-auto">
                    <Small href={`/v3/tv/${court.id}`}>TV screen</Small>
                    <Small href={`/v3/coach/${court.id}`}>Score it</Small>
                  </div>
                </div>
              );
            })}
          </div>
        </section>
      )}

      <section>
        <Heading>Screens</Heading>
        <div className="grid grid-cols-2 sm:grid-cols-4 land:grid-cols-4 gap-2">
          <Small href="/v3/board">Big board</Small>
          <Small href="/v3/ceremony">Awards</Small>
          <Small href="/v3/player">Player card</Small>
          <Small href="/standings">Standings</Small>
        </div>
      </section>

      <section>
        <Heading>Records</Heading>
        <div className="grid grid-cols-2 sm:grid-cols-4 land:grid-cols-4 gap-2">
          <Small href="/players">Players</Small>
          <Small href="/history">Past events</Small>
          <Small href="/results">Print results</Small>
          <Small href="/draw">Draw sheet</Small>
        </div>
      </section>

      <details className="text-white/80 text-sm">
        <summary className="cursor-pointer min-h-[2.75rem] flex items-center">Older versions</summary>
        <div className="flex flex-wrap gap-x-5">
          {(
            [
              ["/scorer", "First scorer"],
              ["/display", "First TV display"],
              ["/control", "First TV control"],
              ["/bracket", "Public bracket"],
              ["/v2", "Version 2"],
            ] as const
          ).map(([href, label]) => (
            <Link key={href} href={href} className="underline underline-offset-4 min-h-[2.75rem] flex items-center">
              {label}
            </Link>
          ))}
        </div>
      </details>
      {snapshot && <FreshnessNotice lastSyncAt={lastSyncAt} />}
    </main>
  );
}
