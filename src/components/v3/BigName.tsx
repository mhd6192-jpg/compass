// Only the "&" the draw itself puts between two people. "Sun and Sea" is a name.
const peopleIn = (name: string) => name.split(/\s*&\s*/).filter(Boolean);

/**
 * A name across a television, one person to a line.
 *
 * At a fixed size "Leo Banks & Dan Roe" broke wherever the glass ran out, which
 * left DAN at the end of one line and ROE alone under it. The size here follows
 * the longest name instead, so each person's name lands whole.
 */
export function bigNameSize(name: string, vw: number, vh: number): string {
  const people = peopleIn(name);
  const longest = Math.max(...people.map((n) => n.length), 1);
  // Oswald's capitals run just over half an em; the "&" and its space are two more.
  const widest = longest + (people.length > 1 ? 2 : 0);
  return `min(${vw}vw, ${Math.round((84 / (widest * 0.54)) * 10) / 10}vw, ${Math.round(vh / people.length)}vh)`;
}

export default function BigName({ name }: { name: string }) {
  const people = peopleIn(name);
  return (
    <>
      {people.map((n, i) => (
        <span key={`${n}-${i}`} className="block">
          {n}
          {i < people.length - 1 ? " &" : ""}
        </span>
      ))}
    </>
  );
}
