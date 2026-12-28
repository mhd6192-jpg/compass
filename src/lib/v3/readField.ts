import type { TournamentFormat } from "@/lib/bracket/formats";

export interface FieldNow {
  status: string;
  format: TournamentFormat;
  refusals: Partial<Record<"replace" | "withdraw" | "add", string | null>>;
  players: Array<{ id: string; name: string; seed: number; played: number; withdrawn: boolean; replacedBy: string | null }>;
}

/**
 * Who is in the draw, or a failure — never an empty list standing in for one.
 *
 * `fetch` only rejects when nothing came back at all, so a server saying "I could
 * not read it" has to be turned into an error here or every caller takes it for
 * a draw with nobody in it.
 */
export async function readField(): Promise<FieldNow> {
  const res = await fetch("/api/field");
  const field = (await res.json()) as FieldNow;
  if (!res.ok || !Array.isArray(field.players)) throw new Error("The field could not be read.");
  return field;
}
