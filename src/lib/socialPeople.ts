/**
 * The people who come to socials, kept so they can be put in a draw in one tap.
 *
 * The admin system holds a registration list per social. That answers "who is
 * coming tonight" and nothing else: somebody who has been to twenty socials and
 * walks in without registering has to be typed. This keeps a copy of those lists,
 * so the whole social crowd can be searched at once, with how often each of them
 * comes and when they last did.
 *
 * It is a copy and only a copy. The admin system stays the record of who
 * registered for what; everything here is filled by reading it, a month at a
 * time, newest first.
 *
 * And it is optional. A database without these tables, or a deployment without
 * the link, still lists the people who have played in a draw here before.
 */
import type { PrismaClient } from "@prisma/client";
import {
  SOCIAL_WINDOW_MS,
  SOCIALS_PER_ANSWER,
  socialEntrants,
  socialsBetween,
  type SocialEntrant,
  type SocialEventSummary,
} from "./alhayat";
import { nameKeyOf } from "./members";
import { isMissingTable } from "./v2/reset";

const DAY_MS = 24 * 60 * 60 * 1000;
/** A list is read again until this long after the night, while it can still change. */
const SETTLES_AFTER_MS = 3 * DAY_MS;
/** Registration lists asked for at the same time. The admin system is shared. */
const AT_ONCE = 4;

export interface SocialPersonRow {
  /** Stable for the screen's lists; not a member id. */
  id: string;
  name: string;
  memberId: string | null;
  ntrp: number | null;
  isGuest: boolean;
  /** Socials registered for, of the ones read so far. */
  socials: number;
  lastSocial: string | null;
  /** Draws finished in this app. */
  draws: number;
}

export interface StoredSocial {
  id: string;
  name: string;
  startAt: string;
  registeredCount: number;
  /** Ids into the people list. Empty until its registrations have been read. */
  people: string[];
}

export interface SocialDirectory {
  /** False when the database has not been given the tables yet. */
  ready: boolean;
  people: SocialPersonRow[];
  socials: StoredSocial[];
}

const personKey = (e: Pick<SocialEntrant, "name" | "memberId">) =>
  e.memberId ? `m:${e.memberId}` : `g:${nameKeyOf(e.name)}`;

/** Writes one social's registration list over whatever was held for it before. */
export async function storeSocial(
  prisma: PrismaClient,
  event: SocialEventSummary,
  entrants: SocialEntrant[] | null
): Promise<void> {
  const fields = { name: event.name, startAt: new Date(event.startAt), registeredCount: event.registeredCount };
  await prisma.socialEvent.upsert({ where: { id: event.id }, create: { id: event.id, ...fields }, update: fields });
  if (!entrants) return;

  const byKey = new Map(entrants.map((e) => [personKey(e), e]));
  const asOf = fields.startAt;
  const known = await prisma.socialPerson.findMany({ where: { key: { in: [...byKey.keys()] } } });
  const have = new Map(known.map((p) => [p.key, p]));

  const fresh = [...byKey].filter(([key]) => !have.has(key));
  if (fresh.length > 0) {
    await prisma.socialPerson.createMany({
      data: fresh.map(([key, e]) => ({ key, name: e.name, nameKey: nameKeyOf(e.name), memberId: e.memberId, ntrp: e.ntrp, asOf })),
      skipDuplicates: true,
    });
  }
  // The latest social has the last word on what somebody is called. The date is
  // checked again as it is written, because several lists are read at once.
  for (const [key, e] of byKey) {
    const was = have.get(key);
    if (was && was.asOf >= asOf) continue;
    await prisma.socialPerson.updateMany({
      where: { key, asOf: { lt: asOf } },
      data: { name: e.name, nameKey: nameKeyOf(e.name), ntrp: e.ntrp, asOf },
    });
  }

  const ids = await prisma.socialPerson.findMany({ where: { key: { in: [...byKey.keys()] } }, select: { id: true } });
  // Replaced, not added to: somebody who cancelled was not there.
  await prisma.$transaction([
    prisma.socialAttendance.deleteMany({ where: { eventId: event.id } }),
    prisma.socialAttendance.createMany({ data: ids.map((p) => ({ personId: p.id, eventId: event.id })), skipDuplicates: true }),
    prisma.socialEvent.update({ where: { id: event.id }, data: { entrantsReadAt: new Date() } }),
  ]);
}

export interface SyncStep {
  /** False when the admin system did not answer; nothing was changed. */
  reached: boolean;
  /** How many socials this stretch of time held. */
  socials: number;
  /** Where to carry on from, or null when it cannot go further back. */
  next: string | null;
}

/**
 * Reads one month of socials, ending at `before`.
 *
 * One month per call, because a year of registration lists is more than one
 * request should be asked to wait for. The screen calls it again with `next`
 * for as long as it wants to go back, and shows what has arrived meanwhile.
 */
export async function syncSocials(prisma: PrismaClient, before: Date, now = new Date()): Promise<SyncStep> {
  let from = new Date(before.getTime() - SOCIAL_WINDOW_MS);
  let events = await socialsBetween(from, before);
  if (!events) return { reached: false, socials: 0, next: before.toISOString() };

  // A full answer may be a cut-off one. Ask for less until it is not.
  while (events.length >= SOCIALS_PER_ANSWER && before.getTime() - from.getTime() > DAY_MS) {
    from = new Date(before.getTime() - (before.getTime() - from.getTime()) / 2);
    const closer: SocialEventSummary[] | null = await socialsBetween(from, before);
    if (!closer) return { reached: false, socials: 0, next: before.toISOString() };
    events = closer;
  }

  const held = new Map(
    (await prisma.socialEvent.findMany({ where: { id: { in: events.map((e) => e.id) } } })).map((e) => [e.id, e])
  );
  const queue = [...events];
  await Promise.all(
    Array.from({ length: Math.min(AT_ONCE, queue.length) }, async () => {
      for (let e = queue.shift(); e; e = queue.shift()) {
        const readAt = held.get(e.id)?.entrantsReadAt;
        const settled = readAt && readAt.getTime() > new Date(e.startAt).getTime() + SETTLES_AFTER_MS;
        if (settled) continue;
        const list = await socialEntrants(e.id);
        // No event in the answer means there was no answer, not an empty night.
        await storeSocial(prisma, e, list.event ? list.entrants : null);
      }
    })
  );

  // A social taken off the club's calendar should not go on being offered here.
  await prisma.socialEvent.deleteMany({
    where: { startAt: { gte: from, lte: before, gt: now }, id: { notIn: events.map((e) => e.id) } },
  });

  return { reached: true, socials: events.length, next: from.toISOString() };
}

/** Everybody the club could put in a draw, most regular first. */
export async function readDirectory(prisma: PrismaClient): Promise<SocialDirectory> {
  const played = await playedHere(prisma);
  let people: SocialPersonRow[] = [];
  let socials: StoredSocial[] = [];
  let ready = true;

  try {
    const rows = await prisma.socialPerson.findMany({
      include: { attendances: { select: { event: { select: { startAt: true } } } } },
    });
    const events = await prisma.socialEvent.findMany({
      orderBy: { startAt: "desc" },
      take: 200,
      include: { attendances: { select: { personId: true } } },
    });
    const now = Date.now();
    people = rows.map((p) => {
      const past = p.attendances.map((a) => a.event.startAt.getTime()).filter((t) => t <= now);
      const draws = played.get(p.nameKey)?.draws ?? 0;
      played.delete(p.nameKey);
      return {
        id: p.id,
        name: p.name,
        memberId: p.memberId,
        ntrp: p.ntrp,
        isGuest: !p.memberId,
        socials: past.length,
        lastSocial: past.length ? new Date(Math.max(...past)).toISOString() : null,
        draws,
      };
    });
    socials = events.map((e) => ({
      id: e.id,
      name: e.name,
      startAt: e.startAt.toISOString(),
      registeredCount: e.registeredCount,
      people: e.attendances.map((a) => a.personId),
    }));
  } catch (e) {
    if (!isMissingTable(e)) throw e;
    ready = false;
  }

  // Played in a draw here without ever registering for a social: still somebody
  // the organiser knows by name and may want tonight.
  for (const [key, p] of played) {
    people.push({ id: `c:${key}`, name: p.name, memberId: null, ntrp: null, isGuest: false, socials: 0, lastSocial: null, draws: p.draws });
  }
  people.sort((a, b) => b.socials + b.draws - (a.socials + a.draws) || a.name.localeCompare(b.name));
  return { ready, people, socials };
}

async function playedHere(prisma: PrismaClient): Promise<Map<string, { name: string; draws: number }>> {
  try {
    const rows = await prisma.clubMember.findMany({ include: { _count: { select: { results: true } } } });
    return new Map(rows.map((r) => [r.nameKey, { name: r.name, draws: r._count.results }]));
  } catch {
    return new Map();
  }
}
