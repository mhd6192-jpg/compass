/**
 * Moving a field between people and pairs.
 *
 * A doubles group enters "Ana / Ben" as one row; an americano enters Ana and Ben
 * separately. Changing the type of draw after it has started means crossing that
 * line with sixteen names already typed, and nobody should have to type them
 * again.
 *
 * Imports nothing, so the setup form and the server split a pair the same way.
 */

const SEPARATOR = /\s*[/&+]\s*|\s+and\s+/i;

/** The people in one entry: two for a pair, one for anybody entered alone. */
export function peopleInEntry(entry: string): string[] {
  return entry
    .split(SEPARATOR)
    .map((p) => p.trim().replace(/\s+/g, " "))
    .filter(Boolean);
}

export function isPairEntry(entry: string): boolean {
  return peopleInEntry(entry).length > 1;
}

/** Every person in the field, in order, each once. */
export function toPeople(entries: string[]): string[] {
  const seen = new Set<string>();
  return entries.flatMap(peopleInEntry).filter((p) => {
    const key = p.toLocaleLowerCase();
    return seen.has(key) ? false : (seen.add(key), true);
  });
}

/**
 * Neighbours in the list become partners. Somebody left over stays on their own,
 * where the organiser can see they still need a partner.
 */
export function toPairs(entries: string[]): string[] {
  const people = toPeople(entries);
  const pairs: string[] = [];
  for (let i = 0; i < people.length; i += 2) pairs.push(people.slice(i, i + 2).join(" / "));
  return pairs;
}
