"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { nameKeyOf } from "@/lib/members";
import type { SocialPersonRow, StoredSocial } from "@/lib/socialPeople";
import { useOrganiserStore, type Directory } from "@/store/useOrganiserStore";

/** How far back the first reading goes. */
const HISTORY_MS = 365 * 24 * 60 * 60 * 1000;
/** Reading the club's calendar again sooner than this would find nothing new. */
const FRESH_MS = 5 * 60 * 1000;
const READ_KEY = "compass-socials-read-back-to";

/** Shared by every panel on the page, so opening a second one does not start over. */
let lastReadAt = 0;
let reading = false;

async function post<T>(url: string, body: unknown): Promise<{ status: number; data: T & { error?: string } }> {
  const res = await fetch(url, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });
  return { status: res.status, data: await res.json().catch(() => ({})) };
}

/**
 * Tonight only, straight from the admin system.
 *
 * For a database that has not been given the social tables yet: the list cannot
 * be kept, but tonight's names can still be picked from.
 */
async function tonightOnly(pin: string, held: Directory): Promise<Directory> {
  const today = await post<{ events?: Array<Omit<StoredSocial, "people">> }>("/api/socials", { pin });
  const people = new Map<string, SocialPersonRow>(held.people.map((p) => [nameKeyOf(p.name), p]));
  const socials: StoredSocial[] = [];
  for (const e of today.data.events ?? []) {
    const list = await post<{ entrants?: Array<Pick<SocialPersonRow, "name" | "memberId" | "ntrp" | "isGuest">> }>(
      `/api/socials/${encodeURIComponent(e.id)}/entrants`,
      { pin }
    );
    const ids = (list.data.entrants ?? []).map((p) => {
      const key = nameKeyOf(p.name);
      const was = people.get(key);
      const row: SocialPersonRow = { socials: 0, lastSocial: null, draws: 0, ...was, ...p, id: was?.id ?? `t:${key}` };
      people.set(key, row);
      return row.id;
    });
    socials.push({ ...e, people: ids });
  }
  return { ...held, people: [...people.values()], socials };
}

export function useSocialDirectory() {
  const { pin, setPin, directory, setDirectory } = useOrganiserStore();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [progress, setProgress] = useState<string | null>(null);
  const gone = useRef(false);
  useEffect(() => {
    gone.current = false;
    return () => {
      gone.current = true;
    };
  }, []);

  /** Brings the kept list up to date, a month at a time, showing each as it lands. */
  const bringUpToDate = useCallback(
    async (key: string) => {
      if (reading || Date.now() - lastReadAt < FRESH_MS) return;
      reading = true;
      try {
        // The first time, a year. After that, only what can still have changed.
        const readBefore = localStorage.getItem(READ_KEY);
        const until = Date.now() - (readBefore ? 20 * 24 * 60 * 60 * 1000 : HISTORY_MS);
        let before: string | null = null;
        do {
          const step: { status: number; data: { ready?: boolean; reached?: boolean; socials?: number; next?: string | null; error?: string } } =
            await post("/api/socials/sync", { pin: key, before });
          if (step.status !== 200 || step.data.ready === false) return;
          if (!step.data.reached) {
            if (!gone.current) setError("The club system did not answer, so this is the list as it was last read.");
            return;
          }
          if ((step.data.socials ?? 0) > 0) {
            const now = await post<Directory>("/api/socials/people", { pin: key });
            if (now.status === 200) setDirectory(now.data);
          }
          before = step.data.next ?? null;
          if (before && !gone.current) {
            setProgress(`Reading ${new Date(before).toLocaleDateString("en-GB", { month: "long", year: "numeric" })}…`);
          }
        } while (before && Date.parse(before) > until);
        lastReadAt = Date.now();
        localStorage.setItem(READ_KEY, new Date(until).toISOString());
      } catch {
        if (!gone.current) setError("The connection dropped while reading the socials. The names below are the ones already kept.");
      } finally {
        reading = false;
        if (!gone.current) setProgress(null);
      }
    },
    [setDirectory]
  );

  const unlock = useCallback(
    async (typed: string) => {
      setBusy(true);
      setError(null);
      try {
        const out = await post<Directory>("/api/socials/people", { pin: typed });
        if (out.status !== 200) {
          setError(out.data.error ?? "That did not work.");
          return false;
        }
        setPin(typed);
        const dir = out.data;
        setDirectory(!dir.ready && dir.configured ? await tonightOnly(typed, dir) : dir);
        if (dir.configured && dir.ready) void bringUpToDate(typed);
        return true;
      } catch {
        setError("No connection. Try again in a moment.");
        return false;
      } finally {
        setBusy(false);
      }
    },
    [bringUpToDate, setDirectory, setPin]
  );

  // Already unlocked on another panel: carry straight on.
  const started = useRef(false);
  useEffect(() => {
    if (started.current || !pin) return;
    started.current = true;
    if (!directory) void unlock(pin);
    else if (directory.configured && directory.ready) void bringUpToDate(pin);
  }, [pin, directory, unlock, bringUpToDate]);

  return { directory: pin ? directory : null, busy, error, progress, unlock };
}
