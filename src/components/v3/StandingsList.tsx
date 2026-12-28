import { standingsTables } from "@/lib/standings";
import { isRotatingPartners, tallyUnit, type MatchDTO } from "@/lib/types";

/**
 * The table, for a screen somebody is holding.
 *
 * It leads with whatever the format ranks on. The page this came from printed
 * wins first and "ties broken by points" over an americano, where points are the
 * whole of it, and showed a team event without the teams.
 */
export default function StandingsList({
  matches,
  tournament,
  mine,
}: {
  matches: MatchDTO[];
  tournament: { format: string; tiebreakMode?: string };
  /** Picked out in the table: whoever is on this court. */
  mine?: Set<string>;
}) {
  const unit = tallyUnit(tournament.tiebreakMode);
  const byPoints = isRotatingPartners(tournament.format);
  return (
    <>
      {standingsTables(matches, tournament.format).map((table) => (
        <section key={table.key}>
          {table.label && <h3 className="font-display uppercase text-gold text-lg mb-2">{table.label}</h3>}
          <table className="w-full border-separate border-spacing-y-1.5">
            <thead>
              <tr className="font-display uppercase text-sm text-white/80">
                <th className="w-10 text-center font-medium">#</th>
                <th className="text-left font-medium pl-2">Name</th>
                {byPoints && <th className="w-16 text-center font-medium text-gold">{unit.short}</th>}
                <th className="w-12 text-center font-medium">Won</th>
                <th className="w-12 text-center font-medium">Lost</th>
                {!byPoints && <th className="w-16 text-center font-medium">{unit.short}</th>}
              </tr>
            </thead>
            <tbody>
              {table.rows.map((r, i) => {
                const here = !!mine?.has(r.id);
                const cell = `py-2.5 ${here ? "bg-gold/20" : "bg-court-panel"}`;
                const tally = (
                  <td className={`${cell} text-center font-display tabular-nums text-xl ${byPoints ? "font-bold text-gold" : "text-white rounded-r-xl"}`}>
                    {r.pointsFor}
                  </td>
                );
                return (
                  <tr key={r.id}>
                    <td className={`${cell} rounded-l-xl text-center font-display tabular-nums text-xl ${i < 3 && r.played > 0 ? "text-gold font-bold" : "text-white/80"}`}>
                      {i + 1}
                    </td>
                    <td className={`${cell} pl-2 font-display uppercase font-semibold text-lg leading-tight break-words`}>
                      {r.name}
                      {here && <span className="block text-gold text-xs font-normal">On this court</span>}
                    </td>
                    {byPoints && tally}
                    <td className={`${cell} text-center font-display font-bold tabular-nums text-xl`}>{r.won}</td>
                    <td className={`${cell} text-center font-display tabular-nums text-xl text-white/85 ${byPoints ? "rounded-r-xl" : ""}`}>{r.lost}</td>
                    {!byPoints && tally}
                  </tr>
                );
              })}
            </tbody>
          </table>
        </section>
      ))}
    </>
  );
}
