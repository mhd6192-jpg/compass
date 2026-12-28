"use client";

import { useCallback, useEffect, useState } from "react";
import PeoplePicker from "@/components/social/PeoplePicker";
import { formatName } from "@/lib/bracket/formats";
import { entrantWord, isRotatingPartners } from "@/lib/types";
import { readField, type FieldNow } from "@/lib/v3/readField";
import { useOrganiserStore } from "@/store/useOrganiserStore";
import { useV3Store } from "@/store/useV3Store";
import { Choice } from "./LineupBoard";
import Sheet, { Ask } from "./Sheet";

type FieldPlayer = FieldNow["players"][number];

/** What is being typed or picked a name for. */
type Naming = { for: "add" } | { for: "replace"; player: FieldPlayer };

/**
 * Who is playing tonight, and the three things that can be done about it.
 *
 * Most evenings nobody touches it — and then somebody has to leave after three
 * rounds, and this is the difference between carrying a player who is not there
 * and finishing the night.
 *
 * It asks for the organiser PIN rather than the scoring one. This rewrites
 * fixtures that have not been played, which is the same class of thing as
 * erasing a draw, and not something the eight people holding the scoring PIN
 * should be able to do between them.
 */
export default function FieldSheet({ onClose }: { onClose: () => void }) {
  const { pin, setPin } = useOrganiserStore();
  const discipline = useV3Store((s) => s.snapshot?.tournament.discipline);
  const [field, setField] = useState<FieldNow | null>(null);
  const [failed, setFailed] = useState(false);
  const [naming, setNaming] = useState<Naming | null>(null);
  const [typed, setTyped] = useState("");
  const [picking, setPicking] = useState(false);
  const [leaving, setLeaving] = useState<FieldPlayer | null>(null);
  const [scoreFor, setScoreFor] = useState<{ body: Record<string, unknown>; done: string } | null>(null);
  const [note, setNote] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const load = useCallback(() => {
    readField()
      .then((d) => {
        setField(d);
        setFailed(false);
      })
      .catch(() => setFailed(true));
  }, []);
  useEffect(load, [load]);

  async function send(body: Record<string, unknown>, done: string) {
    if (busy) return;
    setBusy(true);
    setError(null);
    setNote(null);
    try {
      const res = await fetch("/api/field", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ ...body, pin: pin.trim() }),
      });
      const out = await res.json().catch(() => ({}));
      if (!res.ok) {
        if (out.code === "score-choice") setScoreFor({ body, done });
        else setError(out.error ?? "That did not work.");
        return;
      }
      setNote(done);
      setNaming(null);
      setTyped("");
      load();
      // The courts and the board are showing a draw that has just changed.
      useV3Store.getState().refresh();
    } catch {
      // The change may have gone through and only the answer been lost, so the
      // list is read again rather than promised to be as it was.
      setError("The connection dropped. Check the list before trying again.");
      load();
    } finally {
      setBusy(false);
    }
  }

  function putIn(name: string) {
    if (!naming) return;
    if (naming.for === "add") void send({ action: "add", name }, `${name} is in the draw.`);
    else void send({ action: "replace", playerId: naming.player.id, name }, `${name} is in for ${naming.player.name}.`);
  }

  const playing = field?.players.filter((p) => !p.withdrawn) ?? [];
  const gone = field?.players.filter((p) => p.withdrawn) ?? [];
  const rotating = isRotatingPartners(field?.format);
  const word = entrantWord(field?.format, discipline);
  // A pair is typed as one row, and the list holds people.
  const one = rotating || discipline === "singles";
  const locked = busy || !pin.trim();

  return (
    <Sheet
      title={`Who's playing${field ? ` (${playing.length})` : ""}`}
      subtitle={field ? formatName(field.format) : undefined}
      onClose={onClose}
      closeLabel="Done"
      busy={busy}
      footer={
        <div className="flex flex-col gap-2">
          {error && <p role="alert" className="text-live text-sm">{error}</p>}
          {note && !error && <p role="status" className="text-gold text-sm">✓ {note}</p>}
          <div className="flex gap-2">
            <input
              type="password"
              value={pin}
              onChange={(e) => setPin(e.target.value)}
              inputMode="numeric"
              autoComplete="off"
              placeholder="Organiser PIN"
              aria-label="Organiser PIN"
              className="flex-1 min-w-0 rounded-xl border border-white/30 bg-court-bg px-4 min-h-[3rem] text-base"
            />
            {field?.status === "active" && !field.refusals.add && (
              <button
                onClick={() => {
                  setError(null);
                  setTyped("");
                  setNaming({ for: "add" });
                }}
                disabled={locked}
                className="flex-1 rounded-xl bg-gold text-court-bg font-display uppercase font-bold text-base px-3 min-h-[3rem] disabled:opacity-50"
              >
                + Add a {word}
              </button>
            )}
          </div>
        </div>
      }
    >
      {!field ? (
        <p className="text-white/85">{failed ? "Could not read the list. Close this and try again." : "Loading…"}</p>
      ) : field.status !== "active" ? (
        <p className="text-white/85">Nothing is running. Set the field up in setup.</p>
      ) : (
        <>
          {!pin.trim() && <p className="text-white/85 text-sm">Type the organiser PIN below to make changes.</p>}
          <div className="grid gap-2 sm:grid-cols-2 land:grid-cols-2">
            {playing.map((p) => (
              <div key={p.id} className="flex items-center gap-2 rounded-xl border border-court-line bg-court-panel pl-4 pr-2 py-2 min-w-0">
                <span className="flex-1 min-w-0">
                  <span className="block text-base font-semibold leading-tight break-words">{p.name}</span>
                  <span className="block text-white/80 text-sm">
                    {p.played} match{p.played === 1 ? "" : "es"} played
                  </span>
                </span>
                {!field.refusals.replace && (
                  <button
                    onClick={() => {
                      setError(null);
                      setTyped("");
                      setNaming({ for: "replace", player: p });
                    }}
                    disabled={locked}
                    className="rounded-xl border border-white/30 px-3 min-h-[2.75rem] text-sm font-display uppercase disabled:opacity-50"
                  >
                    Swap
                  </button>
                )}
                {!field.refusals.withdraw && (
                  <button
                    onClick={() => setLeaving(p)}
                    disabled={locked}
                    className="rounded-xl border border-live/70 px-3 min-h-[2.75rem] text-sm font-display uppercase text-live disabled:opacity-50"
                  >
                    Leaves
                  </button>
                )}
              </div>
            ))}
          </div>

          {field.refusals.add && <p className="text-white/80 text-sm">{field.refusals.add}</p>}
          {!field.refusals.withdraw && rotating && (
            // Worth saying before rather than after: an americano's promise is
            // that everybody partners everybody once, and that can only hold
            // across a single draw.
            <p className="text-white/80 text-sm">
              Adding or taking somebody out draws the rounds not yet played again, so a pairing from earlier can come round a
              second time. Everything already played stays as it was.
            </p>
          )}

          {gone.length > 0 && (
            <section className="border-t border-court-line pt-3">
              <h3 className="font-display uppercase text-base mb-1">Left tonight</h3>
              {gone.map((p) => (
                <p key={p.id} className="text-white/85 text-sm">
                  {p.name}
                  {p.replacedBy ? `, ${p.replacedBy} took their place` : ""}
                  <span className="text-white/75"> · keeps {p.played} match{p.played === 1 ? "" : "es"}</span>
                </p>
              ))}
            </section>
          )}
        </>
      )}

      {naming && !picking && !scoreFor && (
        <Ask
          title={naming.for === "add" ? `Who is joining?` : `Who is in for ${naming.player.name}?`}
          actions={
            <>
              <Choice label={busy ? "Saving…" : "Put them in"} strong disabled={locked || !typed.trim()} onClick={() => putIn(typed.trim())} />
              {one && <Choice label="Pick from the social list" disabled={busy} onClick={() => setPicking(true)} />}
              <Choice label="Cancel" disabled={busy} onClick={() => setNaming(null)} />
            </>
          }
        >
          {naming.for === "replace" && naming.player.played > 0 && (
            <p className="mb-3">
              {rotating
                ? `${naming.player.name} keeps the matches already played.`
                : `They take over the whole place in the draw, including the ${naming.player.played} already played.`}
            </p>
          )}
          <input
            value={typed}
            autoFocus
            onChange={(e) => setTyped(e.target.value)}
            placeholder={one ? "Name" : "Name / Name"}
            aria-label="Name"
            autoCapitalize="words"
            autoCorrect="off"
            spellCheck={false}
            className="w-full rounded-xl border border-white/30 bg-court-bg px-4 py-3 text-base text-white"
          />
          {error && <p role="alert" className="text-live mt-2">{error}</p>}
        </Ask>
      )}

      {leaving && (
        <Ask
          title={`${leaving.name} leaves now?`}
          actions={
            <>
              <Choice
                label="Yes, take them out"
                strong
                onClick={() => {
                  setLeaving(null);
                  void send({ action: "withdraw", playerId: leaving.id }, `${leaving.name} is out of the draw.`);
                }}
              />
              <Choice label="Cancel" onClick={() => setLeaving(null)} />
            </>
          }
        >
          {rotating
            ? "The rounds not yet played are drawn again without them."
            : "Their matches still to play are taken out of the group. What they have played stays in the table."}
        </Ask>
      )}

      {scoreFor && (
        <Ask
          title="Their match already has points on it"
          actions={
            <>
              <Choice
                label="Keep the score"
                detail="Carry on from the points on the board."
                strong
                onClick={() => {
                  setScoreFor(null);
                  void send({ ...scoreFor.body, scores: "keep" }, scoreFor.done);
                }}
              />
              <Choice
                label="Start again from 0–0"
                detail="The points on that match are wiped."
                onClick={() => {
                  setScoreFor(null);
                  void send({ ...scoreFor.body, scores: "reset" }, scoreFor.done);
                }}
              />
              <Choice label="Cancel" onClick={() => setScoreFor(null)} />
            </>
          }
        />
      )}

      {picking && (
        <Sheet title="Pick somebody" subtitle="From the club's socials" onClose={() => setPicking(false)} closeLabel="Back">
          <PeoplePicker
            single
            taken={playing.map((p) => p.name)}
            actions={({ people }) => (
              <button
                disabled={people.length === 0}
                onClick={() => {
                  setPicking(false);
                  putIn(people[0].name);
                }}
                className="w-full rounded-xl bg-gold text-court-bg font-display uppercase font-bold text-base min-h-[3.25rem] disabled:opacity-50"
              >
                {people.length ? `Put ${people[0].name} in` : "Pick one person"}
              </button>
            )}
          />
        </Sheet>
      )}
    </Sheet>
  );
}
