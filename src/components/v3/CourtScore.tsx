import { nowColumns } from "@/lib/v3/scoreColumns";
import type { MatchDTO } from "@/lib/types";

/** Two names and their score, with a word over every number. For a card on a phone. */
export default function CourtScore({ match, live }: { match: MatchDTO; live: boolean }) {
  const columns = nowColumns(match);
  return (
    <div className="flex flex-col gap-1">
      <div className="flex justify-end -mb-1">
        {columns.map((c) => (
          <span key={c.key} className="w-16 text-center text-white/80 text-sm">{c.label}</span>
        ))}
      </div>
      {([1, 2] as const).map((slot) => {
        const player = slot === 1 ? match.player1 : match.player2;
        const winning = match.winnerId && player?.id === match.winnerId;
        return (
          <div key={slot} className="flex items-center text-xl leading-tight">
            <span className={`flex-1 min-w-0 break-words font-display uppercase ${winning ? "text-gold" : "text-white"}`}>
              {player?.name ?? "TBD"}
            </span>
            {columns.map((c) => (
              <span
                key={c.key}
                className={`w-16 shrink-0 text-center font-display font-bold tabular-nums text-3xl ${live && c.kind === "points" ? "text-gold" : "text-white"}`}
              >
                {c.values[slot - 1]}
              </span>
            ))}
          </div>
        );
      })}
    </div>
  );
}
