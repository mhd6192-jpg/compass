"use client";

import { useMemo, useState } from "react";
import { nameKeyOf } from "@/lib/members";
import type { SocialPersonRow, StoredSocial } from "@/lib/socialPeople";
import { useOrganiserStore, type Handover, type PickedPerson } from "@/store/useOrganiserStore";
import { SheetTabs } from "../v3/Sheet";
import { useSocialDirectory } from "./useSocialDirectory";

/**
 * The people who come to socials, to pick a draw from.
 *
 * Everybody registered in the club's own system, tonight's list first, then
 * everybody who has been before. Nobody should be typing in a name the club
 * already has, or trying to remember who came three weeks ago.
 */

type Sort = "regular" | "name" | "level";

const HOUR = 60 * 60 * 1000;
const day = (iso: string) => new Date(iso).toLocaleDateString("en-GB", { weekday: "short", day: "numeric", month: "short" });
const time = (iso: string) => new Date(iso).toLocaleTimeString("en-GB", { hour: "2-digit", minute: "2-digit" });

/** The night this draw would belong to: today's, or one that has just run past midnight. */
export function isTonight(social: Pick<StoredSocial, "startAt">, now = Date.now()): boolean {
  const start = Date.parse(social.startAt);
  return new Date(start).toDateString() === new Date(now).toDateString() || (now - start > 0 && now - start < 8 * HOUR);
}

const asPicked = (p: SocialPersonRow): PickedPerson => ({ name: p.name, memberId: p.memberId, ntrp: p.ntrp, isGuest: p.isGuest });

export default function PeoplePicker({
  taken = [],
  actions,
  single = false,
}: {
  /** Names already in the draw. Shown, and not offered again. */
  taken?: string[];
  /** The buttons at the bottom, given what is ticked. */
  actions: (picked: Handover, clear: () => void) => React.ReactNode;
  /** One person at a time: ticking somebody unticks the last. */
  single?: boolean;
}) {
  const { directory, busy, error, progress, unlock } = useSocialDirectory();
  const heldPin = useOrganiserStore((s) => s.pin);
  const [typedPin, setTypedPin] = useState("");
  const [tab, setTab] = useState<"socials" | "everyone">("socials");
  const [openId, setOpenId] = useState<string | null>(null);
  const [linked, setLinked] = useState<string | null>(null);
  const [search, setSearch] = useState("");
  const [sort, setSort] = useState<Sort>("regular");
  const [ticked, setTicked] = useState<Map<string, PickedPerson>>(new Map());

  const inDraw = useMemo(() => new Set(taken.flatMap((n) => n.split(/[/&+]/).map(nameKeyOf))), [taken]);
  const people = useMemo(() => directory?.people ?? [], [directory]);
  const byId = useMemo(() => new Map(people.map((p) => [p.id, p])), [people]);
  const socials = directory?.socials ?? [];
  const now = Date.now();
  const tonight = socials.filter((s) => isTonight(s, now));
  const coming = socials.filter((s) => !tonight.includes(s) && Date.parse(s.startAt) > now).reverse();
  const past = socials.filter((s) => !tonight.includes(s) && Date.parse(s.startAt) <= now);
  const open = socials.find((s) => s.id === openId) ?? null;
  const everyone = !directory?.configured || socials.length === 0 || tab === "everyone";

  const query = nameKeyOf(search);
  const roster = open && !everyone ? open.people.map((id) => byId.get(id)).filter((p): p is SocialPersonRow => !!p) : people;
  const shown = useMemo(() => {
    const list = query ? roster.filter((p) => nameKeyOf(p.name).includes(query)) : [...roster];
    if (sort === "name") list.sort((a, b) => a.name.localeCompare(b.name));
    if (sort === "level") list.sort((a, b) => (b.ntrp ?? 0) - (a.ntrp ?? 0) || a.name.localeCompare(b.name));
    return list;
  }, [roster, query, sort]);
  const unknown = query.length > 1 && !people.some((p) => nameKeyOf(p.name) === query) && !ticked.has(query);

  const toggle = (p: PickedPerson) => {
    const key = nameKeyOf(p.name);
    if (inDraw.has(key)) return;
    setTicked((was) => {
      const next = single ? new Map<string, PickedPerson>() : new Map(was);
      if (was.has(key)) next.delete(key);
      else next.set(key, p);
      return next;
    });
  };
  const tickAll = (list: SocialPersonRow[], on: boolean) =>
    setTicked((was) => {
      const next = new Map(was);
      for (const p of list) {
        const key = nameKeyOf(p.name);
        if (on && !inDraw.has(key)) next.set(key, asPicked(p));
        else next.delete(key);
      }
      return next;
    });

  function openSocial(s: StoredSocial) {
    setOpenId(s.id);
    setSearch("");
    // Registering for tonight means they said they are coming, so everybody
    // starts ticked and the two who did not turn up are unticked. An old social
    // is a place to look somebody up, and starts empty.
    if (!single && Date.parse(s.startAt) > now - 8 * HOUR) {
      tickAll(s.people.map((id) => byId.get(id)).filter((p): p is SocialPersonRow => !!p), true);
    }
    if (isTonight(s, now)) setLinked(s.id);
  }

  if (!directory) {
    return (
      <form
        onSubmit={(e) => {
          e.preventDefault();
          if (typedPin.trim()) void unlock(typedPin.trim());
        }}
        className="rounded-2xl border border-court-line bg-court-panel p-5 flex flex-col gap-3 max-w-md w-full mx-auto"
      >
        {heldPin && busy ? (
          <p className="text-white/85">Opening the list…</p>
        ) : (
          <>
            <label className="font-display uppercase text-lg" htmlFor="social-pin">Organiser PIN</label>
            <p className="text-white/85 text-sm -mt-2">The list is the club&apos;s own membership, so it stays behind your PIN.</p>
            <input
              id="social-pin"
              type="password"
              inputMode="numeric"
              autoComplete="off"
              value={typedPin}
              onChange={(e) => setTypedPin(e.target.value)}
              className="rounded-xl border border-white/30 bg-court-bg px-4 py-3 text-lg"
            />
            <button disabled={busy || !typedPin.trim()} className="rounded-xl bg-gold text-court-bg font-display uppercase font-bold text-base min-h-[3rem] disabled:opacity-50">
              {busy ? "Opening…" : "Open the list"}
            </button>
          </>
        )}
        {error && <p role="alert" className="text-live text-sm">{error}</p>}
      </form>
    );
  }

  const link = socials.find((s) => s.id === linked);
  const picked: Handover = {
    people: [...ticked.values()],
    social: link
      ? { id: link.id, name: link.name, roster: link.people.map((id) => byId.get(id)).filter((p): p is SocialPersonRow => !!p).map(asPicked) }
      : null,
  };

  const socialRow = (s: StoredSocial) => (
    <button
      key={s.id}
      onClick={() => openSocial(s)}
      className={`w-full rounded-2xl border px-4 py-3 text-left flex items-center gap-3 ${
        isTonight(s, now) ? "border-gold bg-gold/10" : "border-court-line bg-court-panel"
      }`}
    >
      <span className="flex-1 min-w-0">
        <span className="block font-display uppercase font-semibold text-lg leading-tight break-words">{s.name}</span>
        <span className="block text-white/85 text-sm">
          {isTonight(s, now) ? `Tonight, ${time(s.startAt)}` : `${day(s.startAt)}, ${time(s.startAt)}`}
        </span>
      </span>
      <span className="shrink-0 text-right">
        <span className="block font-display font-bold tabular-nums text-2xl text-gold leading-none">{s.people.length || s.registeredCount}</span>
        <span className="block text-white/80 text-xs">people</span>
      </span>
    </button>
  );
  const group = (title: string, list: StoredSocial[]) =>
    list.length > 0 && (
      <section className="flex flex-col gap-2">
        <h3 className="font-display uppercase text-base text-white">{title}</h3>
        <div className="grid gap-2 sm:grid-cols-2 land:grid-cols-2">{list.map(socialRow)}</div>
      </section>
    );

  return (
    <div className="flex flex-col gap-4">
      {error && <p role="alert" className="text-gold text-sm">{error}</p>}
      {!directory.configured && (
        <p className="rounded-xl border border-court-line bg-court-panel px-4 py-3 text-sm text-white/85">
          This app is not connected to the club&apos;s system yet, so these are the people from draws played here.
        </p>
      )}
      {directory.configured && !directory.ready && (
        <p className="rounded-xl border border-court-line bg-court-panel px-4 py-3 text-sm text-white/85">
          Tonight&apos;s social is live. Past socials will appear once the database has been updated (npx prisma db push).
        </p>
      )}
      {directory.configured && socials.length > 0 && (
        <SheetTabs
          value={tab}
          onChange={(t) => {
            setTab(t);
            setOpenId(null);
          }}
          tabs={[
            { id: "socials", label: "Socials" },
            { id: "everyone", label: `Everyone (${people.length})` },
          ]}
        />
      )}
      {progress && <p className="text-white/80 text-sm" aria-live="polite">{progress}</p>}

      {!everyone && !open ? (
        <>
          {group("Tonight", tonight)}
          {group("Coming up", coming)}
          {group("Past socials", past)}
        </>
      ) : (
        <>
          {open && !everyone && (
            <div className="flex items-center gap-3">
              <button onClick={() => setOpenId(null)} className="shrink-0 rounded-xl border border-white/30 min-h-[2.75rem] px-4 font-display uppercase text-sm">
                ‹ Back
              </button>
              <p className="min-w-0">
                <span className="block font-display uppercase font-semibold text-lg leading-tight break-words">{open.name}</span>
                <span className="block text-white/80 text-sm">{day(open.startAt)}</span>
              </p>
            </div>
          )}
          <div className="flex items-center gap-2 flex-wrap">
            <input
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              placeholder="Search by name"
              aria-label="Search by name"
              autoCorrect="off"
              spellCheck={false}
              className="w-full land:w-auto land:flex-1 land:min-w-[10rem] rounded-xl border border-white/30 bg-court-panel px-4 min-h-[3rem] land:min-h-[2.5rem] text-base"
            />
            {(
              [
                ["regular", "Most regular"],
                ["name", "A–Z"],
                ["level", "Level"],
              ] as Array<[Sort, string]>
            ).map(([id, label]) => (
              <button
                key={id}
                aria-pressed={sort === id}
                onClick={() => setSort(id)}
                className={`rounded-full px-4 min-h-[2.5rem] text-sm ${sort === id ? "bg-white text-court-bg font-semibold" : "border border-court-line text-white/85"}`}
              >
                {label}
              </button>
            ))}
            {!single && open && !everyone && (
              <button
                onClick={() => tickAll(roster, !roster.every((p) => ticked.has(nameKeyOf(p.name)) || inDraw.has(nameKeyOf(p.name))))}
                className="ml-auto text-gold text-sm underline underline-offset-4 min-h-[2.5rem] px-1"
              >
                {roster.every((p) => ticked.has(nameKeyOf(p.name)) || inDraw.has(nameKeyOf(p.name))) ? "Untick everybody" : "Tick everybody"}
              </button>
            )}
          </div>

          {unknown && (
            <button
              onClick={() => {
                toggle({ name: search.trim().replace(/\s+/g, " "), memberId: null, ntrp: null, isGuest: true });
                setSearch("");
              }}
              className="rounded-xl border-2 border-dashed border-gold/70 px-4 min-h-[3.25rem] text-left text-gold"
            >
              + Add “{search.trim()}” as somebody new
            </button>
          )}
          {shown.length === 0 && !unknown && <p className="text-white/80">{people.length === 0 ? "Nobody yet." : "Nobody by that name."}</p>}

          <div className="grid gap-2 sm:grid-cols-2 land:grid-cols-2 lg:grid-cols-3">
            {shown.map((p) => {
              const key = nameKeyOf(p.name);
              const already = inDraw.has(key);
              const on = ticked.has(key);
              const facts = [
                p.ntrp !== null ? `Level ${p.ntrp.toFixed(1)}` : null,
                p.socials > 0 ? `${p.socials} social${p.socials === 1 ? "" : "s"}` : p.draws > 0 ? `${p.draws} draw${p.draws === 1 ? "" : "s"} here` : "First time",
                p.lastSocial ? `last ${new Date(p.lastSocial).toLocaleDateString("en-GB", { day: "numeric", month: "short" })}` : null,
                p.isGuest ? "guest" : null,
              ].filter(Boolean);
              return (
                <button
                  key={p.id}
                  aria-pressed={on}
                  disabled={already}
                  onClick={() => toggle(asPicked(p))}
                  className={`rounded-2xl border-2 px-3 py-2.5 text-left flex items-center gap-3 disabled:opacity-60 ${
                    on ? "border-gold bg-gold/15" : "border-court-line bg-court-panel"
                  }`}
                >
                  <span
                    aria-hidden
                    className={`shrink-0 w-7 h-7 rounded-lg flex items-center justify-center text-lg font-bold ${on ? "bg-gold text-court-bg" : "border-2 border-white/40"}`}
                  >
                    {on ? "✓" : ""}
                  </span>
                  <span className="min-w-0">
                    <span className="block font-semibold text-base leading-tight break-words">{p.name}</span>
                    <span className="block text-white/80 text-sm">{already ? "Already in the draw" : facts.join(" · ")}</span>
                  </span>
                </button>
              );
            })}
          </div>
        </>
      )}

      <div className="sticky bottom-0 -mb-4 z-10">
        <div className="bg-court-bg border-t border-court-line pt-3 pb-4 land:py-2 land:flex land:items-center land:gap-4">
          {ticked.size > 0 && !single && (
            <p className="flex items-center justify-between gap-3 text-sm mb-2 land:mb-0 land:w-2/5">
              <span className="text-white/90 line-clamp-1">
                <span className="text-gold font-semibold">{ticked.size} picked:</span> {[...ticked.values()].map((p) => p.name).join(", ")}
              </span>
              <button onClick={() => setTicked(new Map())} className="shrink-0 underline underline-offset-4 text-white/85 min-h-[2.5rem] px-1">
                Clear
              </button>
            </p>
          )}
          <div className="land:flex-1 min-w-0">{actions(picked, () => setTicked(new Map()))}</div>
        </div>
      </div>
    </div>
  );
}
