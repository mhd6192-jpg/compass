/**
 * The club's admin system, seen from here.
 *
 * Al Hayat runs a separate system — members, bookings, payments, and the
 * socials people register for. Those registrations are the list of who is
 * actually coming tonight, which until now was retyped by hand into the setup
 * form while the same names sat in a database next door.
 *
 * This is the only place that talks to it. Three things it is allowed to do:
 * ask which socials are on today, ask who registered for one, and hand the
 * results back when the night is over.
 *
 * SERVER ONLY. `ALHAYAT_INTERNAL_SECRET` is the shared secret the admin app
 * already uses to reach that API, and it must never be sent to a browser —
 * every function here is called from a route handler, never from a component.
 *
 * Nothing here is allowed to stop an evening running. The admin system being
 * down, unconfigured, slow, or answering with something unexpected all end the
 * same way: the organiser types the names in, exactly as they did before this
 * existed. A club night that cannot start because an integration is unwell is
 * a far worse failure than one that is not pre-filled.
 */

import { nameKeyOf } from "./members";

/** Long enough for a cold serverless start next door, short enough to give up on. */
const TIMEOUT_MS = 8_000;

export interface SocialEventSummary {
  id: string;
  name: string;
  startAt: string;
  endAt?: string | null;
  status?: string | null;
  registeredCount: number;
}

/**
 * One person registered for a social.
 *
 * Deliberately narrower than what the admin system sends. Its registration
 * list also carries membership numbers, and those are nothing to do with
 * running a draw — a field that is never read cannot be shown to the wrong
 * person, written to the wrong database or leaked by a route that forgets to
 * check who is asking. The rating stays because the organiser reads it when
 * deciding pairings.
 */
export interface SocialEntrant {
  name: string;
  /** The admin system's member id, where this entrant is a member. */
  memberId: string | null;
  /** Coach-assigned NTRP level, 1.0–7.0. Null for guests and unrated members. */
  ntrp: number | null;
  isGuest: boolean;
}

function config(): { base: string; secret: string } | null {
  const base = process.env.ALHAYAT_API_URL?.trim().replace(/\/+$/, "");
  const secret = process.env.ALHAYAT_INTERNAL_SECRET?.trim();
  if (!base || !secret) return null;
  return { base, secret };
}

/** Whether the link is set up at all — false on a deployment without the vars. */
export function alhayatConfigured(): boolean {
  return config() !== null;
}

/**
 * One request, with every failure flattened to null.
 *
 * Deliberately swallows: a missing variable, a refused connection, a timeout, a
 * non-2xx, and a body that is not the JSON we expected. The caller's job is to
 * carry on without it, not to distinguish between ways of being unavailable.
 */
async function call<T>(path: string, init?: RequestInit): Promise<T | null> {
  const cfg = config();
  if (!cfg) return null;

  const stop = new AbortController();
  const bell = setTimeout(() => stop.abort(), TIMEOUT_MS);
  try {
    const res = await fetch(`${cfg.base}${path}`, {
      ...init,
      signal: stop.signal,
      headers: {
        "Content-Type": "application/json",
        // The same header the admin app uses; see requireInternalSecret there.
        "x-internal-secret": cfg.secret,
        ...(init?.headers ?? {}),
      },
      cache: "no-store",
    });
    if (!res.ok) return null;
    return (await res.json()) as T;
  } catch {
    return null;
  } finally {
    clearTimeout(bell);
  }
}

/**
 * The socials registered for a given local day.
 *
 * The window is built from the organiser's own day rather than UTC: a social at
 * 7pm in Muscat is four hours into the next UTC day, and asking UTC-wise would
 * show tonight's event as tomorrow's.
 */
export async function socialsOn(day: Date): Promise<SocialEventSummary[]> {
  const from = new Date(day);
  from.setHours(0, 0, 0, 0);
  const to = new Date(day);
  to.setHours(23, 59, 59, 999);

  return (await socialsBetween(from, to)) ?? [];
}

/** The most the admin system lists at once, and a little under the longest span it accepts. */
export const SOCIALS_PER_ANSWER = 100;
export const SOCIAL_WINDOW_MS = 30 * 24 * 60 * 60 * 1000;

/**
 * Every social between two moments, or null when the admin system did not answer.
 *
 * The difference matters to the people list: "there were none" is a fact worth
 * remembering, and "it was down" is a reason to ask again later.
 */
export async function socialsBetween(from: Date, to: Date): Promise<SocialEventSummary[] | null> {
  const out = await call<{ events?: SocialEventSummary[] }>(
    `/internal/social-events?from=${encodeURIComponent(from.toISOString())}&to=${encodeURIComponent(to.toISOString())}`
  );
  if (!out || !Array.isArray(out.events)) return null;

  return out.events
    .filter((e) => e && typeof e.id === "string" && typeof e.name === "string")
    .map((e) => ({
      id: e.id,
      name: e.name,
      startAt: e.startAt,
      endAt: e.endAt ?? null,
      status: e.status ?? null,
      registeredCount: Number.isFinite(e.registeredCount) ? e.registeredCount : 0,
    }));
}

/**
 * Who registered for one social — members and guests together.
 *
 * A guest has no member id and no rating, and is just as much a person on a
 * court as anybody else; a list that quietly dropped them would send half a
 * social night home.
 */
export async function socialEntrants(
  socialEventId: string
): Promise<{ event: { id: string; name: string } | null; entrants: SocialEntrant[] }> {
  const out = await call<{
    event?: { id: string; name: string };
    entrants?: SocialEntrant[];
  }>(`/internal/social-events/${encodeURIComponent(socialEventId)}/entrants`);

  if (!out || !Array.isArray(out.entrants)) return { event: null, entrants: [] };

  const entrants = out.entrants
    .map((e) => ({
      name: typeof e?.name === "string" ? e.name.trim().replace(/\s+/g, " ") : "",
      memberId: typeof e?.memberId === "string" ? e.memberId : null,
      ntrp: typeof e?.ntrp === "number" && Number.isFinite(e.ntrp) ? e.ntrp : null,
      isGuest: e?.isGuest === true || !e?.memberId,
    }))
    .filter((e) => e.name.length > 0);

  return { event: out.event ?? null, entrants };
}

export interface ResultsRow {
  rank: number;
  name: string;
  memberIds: string[];
  played: number;
  won: number;
  lost: number;
  pointsFor: number;
  pointsAgainst: number;
}

export interface ResultsPayload {
  /** Stable per Compass archive row, so re-sending updates instead of duplicating. */
  eventRef: string;
  format: string;
  formatName: string;
  scoring: string;
  playedAt: string;
  /** The table that decided the event — teams in a team format, people otherwise. */
  standings: ResultsRow[];
  /**
   * The per-person table, for the formats whose `standings` are teams.
   *
   * A team americano is decided by the team table, so that is what `standings`
   * has to be — but "Team 1" is not anybody, and matching it against a
   * registration list names nobody at all. Without this the hand-back for a
   * whole family of formats would credit two strings and not one of the
   * sixteen people who played, while reporting success. Null where the
   * standings are already people.
   */
  players: ResultsRow[] | null;
  podium: Array<{ place: number; name: string }>;
}

/**
 * Hands the night's results back to the social they belong to.
 *
 * Fire-and-forget by design: the archive in this app is already written by the
 * time this runs, so a failure here costs the admin system a copy and costs the
 * club nothing. `eventRef` is the archive's own id, which makes re-sending safe
 * — saving mid-evening and again at the end updates one row rather than
 * leaving two conflicting accounts of the same social.
 */
export async function pushSocialResults(
  socialEventId: string,
  payload: ResultsPayload
): Promise<boolean> {
  const out = await call<{ ok?: boolean }>(
    `/internal/social-events/${encodeURIComponent(socialEventId)}/results`,
    { method: "POST", body: JSON.stringify({ source: "compass", ...payload }) }
  );
  return out?.ok === true;
}

/**
 * The admin member ids behind one entrant row.
 *
 * An entrant is a person in some formats and a pair in others, and a pair is
 * whatever the organiser typed — "Ana/Ben", "Ana & Ben". Both halves are real
 * people with their own registration, so the row is split before matching
 * rather than looked up whole; matching whole would have found nobody for
 * every doubles draw the club plays, which is most of them.
 *
 * Matched on `nameKeyOf`, the same reduction the club's own member matching
 * uses, so the casing and spacing differences that happen every week do not
 * decide whether a result reaches somebody's record.
 *
 * Returns only what it is sure of. A walk-in nobody registered, and a name
 * spelled differently from the registration, both come back absent — the name
 * still travels with the standings, so the result is attributed to a person by
 * the only means left, reading it.
 */
export function memberIdsFor(
  entrantName: string,
  roster: { name: string; memberId: string | null }[]
): string[] {
  if (!entrantName || roster.length === 0) return [];
  const byKey = new Map<string, string>();
  for (const r of roster) {
    if (r.memberId) byKey.set(nameKeyOf(r.name), r.memberId);
  }
  const ids = entrantName
    .split(/[/&+]|\s+and\s+/i)
    .map((part) => byKey.get(nameKeyOf(part)))
    .filter((id): id is string => !!id);
  // One person entered on both halves of a pair is one person.
  return [...new Set(ids)];
}
