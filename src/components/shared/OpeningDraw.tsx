"use client";

import { useMemo } from "react";
import { openingDraw } from "@/lib/bracket/opening";
import type { TournamentFormat } from "@/lib/bracket/formats";
import { NameChip, useTradePlaces } from "./useTradePlaces";

/**
 * The first matches, before Start is pressed, with names that can be moved.
 *
 * The list on the form decides the draw, but nobody reads "entry 1 plays entry 2"
 * off a list of sixteen boxes. This shows what the list will become, and lets it
 * be put right there and then: drag 3 onto 2 and it is 1 v 3 and 2 v 4.
 */
export default function OpeningDraw({
  format,
  names,
  onTrade,
}: {
  format: TournamentFormat;
  names: string[];
  /** Two positions in the list to change over. */
  onTrade: (a: number, b: number) => void;
}) {
  const draw = useMemo(() => openingDraw(format, names.length), [format, names.length]);
  const trade = useTradePlaces({
    onTrade: (a, b) => onTrade(Number(a), Number(b)),
    labelOf: (p) => names[Number(p)] ?? "",
  });
  if (draw.matches.length === 0 && draw.groups.length === 0) return null;

  const chip = (i: number) => <NameChip key={i} place={String(i)} trade={trade} name={names[i]} />;

  return (
    <div className="flex flex-col gap-3">
      <p className="text-sm leading-snug text-white/85 min-h-[2.75em] sm:min-h-0">
        {trade.held !== null
          ? `Now tap who ${names[Number(trade.held)]} should trade places with.`
          : "Not right? Drag a name onto another to trade places, or tap one and then the other."}
      </p>
      {draw.groups.length + draw.halves.length > 0 && (
        <div className="grid grid-cols-2 gap-3">
          {[...draw.groups, ...draw.halves].map((g) => (
            <div key={g.label} className="rounded-2xl border border-court-line bg-court-panel p-3 flex flex-col gap-2 min-w-0">
              <p className="font-display uppercase text-gold text-sm">{g.label}</p>
              {g.members.map(chip)}
            </div>
          ))}
        </div>
      )}
      {draw.halves.length > 0 && <p className="font-display uppercase text-base text-white mt-2">First matches</p>}
      {draw.matches.length > 0 && (
        <div className="grid sm:grid-cols-2 gap-3">
          {draw.matches.map((m) => (
            <div key={m.label} className="rounded-2xl border border-court-line bg-court-panel p-3 min-w-0">
              <p className="font-display uppercase text-gold text-sm mb-2">{m.label}</p>
              <div className="grid grid-cols-[1fr_auto_1fr] items-center gap-2">
                <div className="flex flex-col gap-2 min-w-0">{m.sides[0].map(chip)}</div>
                <span className="font-display uppercase text-white/70 text-sm">v</span>
                <div className="flex flex-col gap-2 min-w-0">{m.sides[1].map(chip)}</div>
              </div>
            </div>
          ))}
        </div>
      )}
      {draw.waiting.length > 0 && (
        <div className="rounded-2xl border border-court-line bg-court-panel p-3">
          <p className="font-display uppercase text-white/80 text-sm mb-2">{draw.waitingLabel}</p>
          <div className="grid grid-cols-2 sm:grid-cols-3 gap-2">{draw.waiting.map(chip)}</div>
        </div>
      )}
      {trade.ghost}
    </div>
  );
}
