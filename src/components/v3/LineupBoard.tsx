"use client";

import { useEffect, useMemo, useState } from "react";
import PinBar from "@/components/scorer/PinBar";
import { NameChip, useTradePlaces } from "@/components/shared/useTradePlaces";
import { peopleInEntry } from "@/lib/bracket/entrants";
import { formatName } from "@/lib/bracket/formats";
import { clearMatch, pendingFor } from "@/lib/v3/outbox";
import { readField } from "@/lib/v3/readField";
import { postWithRetry } from "@/lib/v3/retry";
import { isRotatingPartners, type MatchDTO, type PlayerDTO } from "@/lib/types";
import { useOrganiserStore } from "@/store/useOrganiserStore";
import { usePinStore } from "@/store/usePinStore";
import { useV3Store } from "@/store/useV3Store";
import Sheet, { Ask } from "./Sheet";

/**
 * Who is playing whom, and the way to change it once the draw is running.
 *
 * The draw used to be fixed the moment Start was pressed: a wrong pair or a
 * missing player meant playing the match under the wrong names and repairing
 * the record later. Here the names on court are things you can pick up. Drop
 * one on another and they trade places; drop somebody who is waiting onto a
 * court and they play; or put a new name in for somebody who is not coming.
 *
 * The rules about what may move live on the server. This shows what is there,
 * sends the move, and turns the two refusals that are really questions — "this
 * match has points on it" and "this match is finished" — into questions.
 */

type Seat = { matchId: string; slot: 1 | 2; member: 0 | 1; player: PlayerDTO; match: MatchDTO };
type Scores = "keep" | "reset";
type Question = { code: string; send: (scores: Scores) => void };
type Note = { text: string; undo?: () => void };

const seatKey = (matchId: string, slot: number, member: number) => `m|${matchId}|${slot}|${member}`;
const personKey = (id: string) => `p|${id}`;

const sideOf = (m: MatchDTO, slot: 1 | 2): PlayerDTO[] => {
  const members = slot === 1 ? m.player1Members : m.player2Members;
  const one = slot === 1 ? m.player1 : m.player2;
  return members ?? (one ? [one] : []);
};
const GROUPS = ["RR", "GA", "GB"];

export default function LineupBoard({
  courtId,
  onClose,
  onChanged,
}: {
  /** The court this was opened from. Its match comes first. */
  courtId?: number;
  onClose: () => void;
  /** Told which matches changed, so a scoring pad can drop what it remembered. */
  onChanged?: () => void;
}) {
  const snapshot = useV3Store((s) => s.snapshot)!;
  const pin = usePinStore((s) => s.pin);
  const { matches, tournament } = snapshot;
  const rotating = isRotatingPartners(tournament.format);

  const [field, setField] = useState<Array<{ id: string; name: string; withdrawn: boolean }>>([]);
  const [playedHere, setKnown] = useState<string[]>([]);
  // Where the organiser has the club's list open, the people on it as well.
  const club = useOrganiserStore((s) => (s.pin ? s.directory : null));
  const known = useMemo(
    () => [...new Set([...playedHere, ...(club?.people.map((p) => p.name) ?? [])])].sort((a, b) => a.localeCompare(b)),
    [playedHere, club]
  );
  const [busy, setBusy] = useState(false);
  const [retrying, setRetrying] = useState(false);
  const [pinInvalid, setPinInvalid] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [note, setNote] = useState<Note | null>(null);
  const [question, setQuestion] = useState<Question | null>(null);
  const [subFor, setSubFor] = useState<PlayerDTO | null>(null);
  const [more, setMore] = useState(false);

  // Everybody in the draw, including whoever is sitting this round out: the
  // matches alone would leave out exactly the person who can step in.
  const roster = matches.map((m) => `${m.id}${m.player1?.name}${m.player2?.name}`).join("|");
  useEffect(() => {
    let gone = false;
    readField()
      .then((d) => !gone && setField(d.players))
      .catch(() => {});
    return () => {
      gone = true;
    };
  }, [roster]);
  useEffect(() => {
    fetch("/api/members/names")
      .then((r) => r.json())
      .then((d) => setKnown(Array.isArray(d.names) ? d.names : []))
      .catch(() => {});
  }, []);

  const { seats, onCourt, next, later, finished, bench } = useMemo(() => {
    const seats = new Map<string, Seat>();
    for (const m of matches) {
      for (const slot of [1, 2] as const) {
        sideOf(m, slot).forEach((player, i) =>
          seats.set(seatKey(m.id, slot, i), { matchId: m.id, slot, member: i as 0 | 1, player, match: m })
        );
      }
    }
    const open = matches.filter((m) => m.status !== "completed" && (m.player1 || m.player2));
    const onCourt = open
      .filter((m) => m.courtSlot === "current" && m.courtId !== null)
      .sort((a, b) => Number(b.courtId === courtId) - Number(a.courtId === courtId) || a.courtId! - b.courtId!);
    const rest = open.filter((m) => !onCourt.includes(m));
    // In a group every match left could be played next, so only the ones already
    // called to a court are worth showing before somebody asks for the rest.
    const soon = (m: MatchDTO) => m.courtId !== null || (m.status !== "pending" && !GROUPS.includes(m.bracket));
    const next = rest.filter(soon).sort((a, b) => Number(b.courtId !== null) - Number(a.courtId !== null) || (a.courtId ?? 0) - (b.courtId ?? 0));
    const later = rest.filter((m) => !soon(m));
    // A finished group or rotating result can have its names put right. A
    // knockout one has already sent somebody on, and undo is the way back.
    const finished = matches.filter(
      (m) => m.status === "completed" && (GROUPS.includes(m.bracket) || m.bracket === "AM") && tournament.format !== "winner-court"
    );

    const playing = new Set(onCourt.flatMap((m) => [...sideOf(m, 1), ...sideOf(m, 2)].map((p) => p.id)));
    const people = field.length
      ? field.filter((p) => !p.withdrawn)
      : [...new Map([...seats.values()].map((s) => [s.player.id, s.player])).values()];
    // Somebody who has had their match can still fill in, but whoever has not
    // played yet comes first in the list.
    const round = Math.min(...onCourt.map((m) => m.round));
    const had = new Set(
      matches
        .filter((m) => m.bracket === "AM" && m.round === round && m.status === "completed")
        .flatMap((m) => [...sideOf(m, 1), ...sideOf(m, 2)].map((p) => p.id))
    );
    const bench = people
      .filter((p) => !playing.has(p.id))
      .map((p) => {
        const queued = next.find((m) => m.courtId !== null && [...sideOf(m, 1), ...sideOf(m, 2)].some((x) => x.id === p.id));
        const note = queued ? `Next on court ${queued.courtId}` : had.has(p.id) ? "Has played this round" : "Free now";
        return { id: p.id, name: p.name, note, wait: queued ? 2 : had.has(p.id) ? 1 : 0 };
      })
      .sort((a, b) => a.wait - b.wait || a.name.localeCompare(b.name));
    return { seats, onCourt, next, later, finished, bench };
  }, [matches, field, courtId, tournament.format]);

  const nameAt = (place: string) => {
    const [kind, id] = place.split("|");
    return kind === "p" ? bench.find((b) => b.id === id)?.name ?? "" : seats.get(place)?.player.name ?? "";
  };

  async function send(body: Record<string, unknown>, touched: string[], done: Note, scores?: Scores) {
    if (touched.some((id) => pendingFor(id) > 0)) {
      setError("Some points on that match have not been sent yet. Wait for the connection, then try again.");
      return;
    }
    setError(null);
    setNote(null);
    setBusy(true);
    const out = await postWithRetry("/api/lineup", { ...body, scores, pin }, () => setRetrying(true));
    setBusy(false);
    setRetrying(false);
    if (out.kind === "offline") {
      setError("No connection, so nothing has changed. Try again in a moment.");
      return;
    }
    if (out.kind === "rejected") {
      if (out.status === 401) setPinInvalid(true);
      if (out.code) setQuestion({ code: out.code, send: (s) => void send(body, touched, { text: done.text }, s) });
      else setError(out.error);
      return;
    }
    // The queue numbers taps from the points it knows about, and after "start
    // again from 0–0" there are none.
    if (scores === "reset") touched.forEach(clearMatch);
    setSubFor(null);
    setNote(done);
    onChanged?.();
    useV3Store.getState().refresh();
  }

  function trade(from: string, to: string) {
    const [a, b] = [seats.get(from), seats.get(to)];
    const [na, nb] = [nameAt(from), nameAt(to)];
    if (a && b) {
      const ref = (s: Seat, holds = s.player.id) => ({ matchId: s.matchId, slot: s.slot, member: s.member, holds });
      const touched = [...new Set([a.matchId, b.matchId])];
      void send({ action: "swap", a: ref(a), b: ref(b) }, touched, {
        text: `${na} and ${nb} have traded places.`,
        undo: () =>
          void send({ action: "swap", a: ref(a, b.player.id), b: ref(b, a.player.id) }, touched, {
            text: "Put back the way it was.",
          }),
      });
      return;
    }
    const seat = a ?? b;
    if (!seat) {
      setError(`${na} and ${nb} are both waiting. Pick one of them, then the place on court they should take.`);
      return;
    }
    const person = (a ? to : from).split("|")[1];
    void send(
      { action: "place", playerId: person, at: { matchId: seat.matchId, slot: seat.slot, member: seat.member, holds: seat.player.id } },
      [seat.matchId],
      { text: `${a ? nb : na} goes in for ${a ? na : nb}.` }
    );
  }

  const moves = useTradePlaces({ onTrade: trade, labelOf: nameAt, disabled: busy });
  const heldSeat = moves.held ? seats.get(moves.held) : undefined;
  const heldPerson: PlayerDTO | null = moves.held
    ? heldSeat?.player ?? { id: moves.held.split("|")[1], name: nameAt(moves.held), seed: 0 }
    : null;

  /** Why the server would refuse, where it can be seen coming. */
  const outOfReach = (m: MatchDTO) => {
    if (!heldSeat || heldSeat.matchId === m.id) return false;
    const h = heldSeat.match;
    if (GROUPS.includes(h.bracket) && GROUPS.includes(m.bracket)) return false;
    return h.bracket !== m.bracket || h.round !== m.round;
  };

  const card = (m: MatchDTO, heading: string) => {
    const points = m.state.totalPoints > 0;
    return (
      <div
        key={m.id}
        className={`rounded-2xl border p-3 min-w-0 ${
          m.courtId === courtId && m.courtSlot === "current" ? "border-gold/70 bg-court-panel2" : "border-court-line bg-court-panel"
        }`}
      >
        <p className="flex items-baseline justify-between gap-2 mb-2">
          <span className="font-display uppercase text-gold text-base font-semibold">{heading}</span>
          <span className="text-white/75 text-xs truncate">
            {m.status === "completed" ? "Finished" : points ? "Being played" : m.roundName}
          </span>
        </p>
        <div className="grid grid-cols-[1fr_auto_1fr] items-center gap-2">
          {([1, 2] as const).map((slot) => {
            const side = sideOf(m, slot);
            const chips = (
              <div key={slot} className="flex flex-col gap-2 min-w-0">
                {side.length === 0 && <p className="text-center text-white/65 text-sm py-3">Not decided yet</p>}
                {side.map((p, i) => (
                  <NameChip key={i} place={seatKey(m.id, slot, i)} trade={moves} name={p.name} align="center" muted={outOfReach(m)} />
                ))}
              </div>
            );
            return slot === 1
              ? [chips, <span key="v" className="font-display uppercase text-white/75 text-sm">v</span>]
              : chips;
          })}
        </div>
      </div>
    );
  };

  const section = (title: string, body: React.ReactNode, hint?: string) => (
    <section className="flex flex-col gap-2">
      <h3 className="font-display uppercase text-base text-white">{title}</h3>
      {hint && <p className="text-white/75 text-sm -mt-1">{hint}</p>}
      {body}
    </section>
  );
  const grid = (cards: React.ReactNode[]) => <div className="grid sm:grid-cols-2 land:grid-cols-2 gap-3">{cards}</div>;

  return (
    <Sheet
      title="Fix the line-up"
      subtitle="Drag a name onto another, or tap one and then the other."
      onClose={onClose}
      closeLabel="Done"
      busy={busy}
      footer={
        <div className="flex flex-col gap-2">
          {error && <p role="alert" className="text-live text-sm">{error}</p>}
          {!error && note && !heldPerson && (
            <p className="flex items-center justify-between gap-3 text-gold text-sm">
              <span>✓ {note.text}</span>
              {note.undo && (
                <button onClick={note.undo} disabled={busy} className="shrink-0 rounded-lg border border-gold/60 px-4 min-h-[2.5rem] font-display uppercase text-sm">
                  Put back
                </button>
              )}
            </p>
          )}
          {heldPerson ? (
            <div className="flex items-center gap-2 flex-wrap">
              <p className="flex-1 min-w-[12rem] text-sm text-white">
                <span className="text-gold font-semibold">{heldPerson.name}</span>: tap whoever they should trade places with.
              </p>
              <button
                onClick={() => {
                  setError(null);
                  setSubFor(heldPerson);
                  moves.release();
                }}
                className="rounded-xl bg-gold text-court-bg font-display uppercase font-bold text-sm px-4 min-h-[2.75rem]"
              >
                Somebody new instead
              </button>
              <button onClick={moves.release} className="rounded-xl border border-white/30 font-display uppercase text-sm px-4 min-h-[2.75rem]">
                Cancel
              </button>
            </div>
          ) : (
            <div className="flex items-center justify-between gap-3">
              <p className="text-white/80 text-sm">
                {busy ? (retrying ? "Reconnecting…" : "Changing…") : "Somebody not here? Tap their name to put a new one in."}
              </p>
              <PinBar invalid={pinInvalid} onDismissInvalid={() => setPinInvalid(false)} />
            </div>
          )}
        </div>
      }
    >
      {onCourt.length > 0 && section("On court", grid(onCourt.map((m) => card(m, `Court ${m.courtId}`))))}
      {bench.length > 0 &&
        section(
          "Not on court",
          <div className="grid grid-cols-2 sm:grid-cols-3 land:grid-cols-4 gap-2">
            {bench.map((p) => (
              <NameChip key={p.id} place={personKey(p.id)} trade={moves} name={p.name} note={p.note} />
            ))}
          </div>,
          "Drop one of these on a name above to send them on."
        )}
      {next.length > 0 &&
        section("Coming up", grid(next.map((m, i) => card(m, m.courtId !== null ? `Next on court ${m.courtId}` : `Waiting, match ${i + 1}`))))}
      {(later.length > 0 || finished.length > 0) && (
        <button
          onClick={() => setMore((v) => !v)}
          className="rounded-xl border border-court-line min-h-[2.75rem] font-display uppercase text-sm text-white/85"
        >
          {more ? "Hide the rest of the draw" : "Show the rest of the draw"}
        </button>
      )}
      {more && later.length > 0 && section("Still to play", grid(later.map((m) => card(m, m.roundName))))}
      {more && finished.length > 0 &&
        section("Finished", grid(finished.map((m) => card(m, m.roundName))), "Moving a name here moves the result with it.")}
      {onCourt.length + next.length + later.length === 0 && (
        <p className="text-white/80 text-sm">There are no matches left to change.</p>
      )}
      {moves.ghost}

      {subFor && (
        <Substitute
          player={subFor}
          known={known}
          pairs={!rotating && tournament.discipline !== "singles"}
          busy={busy}
          error={error}
          onCancel={() => setSubFor(null)}
          onSave={(name) => {
            const touched = onCourt.filter((m) => [...sideOf(m, 1), ...sideOf(m, 2)].some((p) => p.id === subFor.id)).map((m) => m.id);
            void send({ action: "substitute", playerId: subFor.id, name }, touched, { text: `${name} is in for ${subFor.name}.` });
          }}
        />
      )}

      {question?.code === "score-choice" && (
        <Ask
          title="This match already has points on it"
          actions={
            <>
              <Choice
                label="Keep the score"
                detail="The score is right, the names were wrong."
                strong
                onClick={() => {
                  setQuestion(null);
                  question.send("keep");
                }}
              />
              <Choice
                label="Start again from 0–0"
                detail="The wrong people were playing. The points are wiped."
                onClick={() => {
                  setQuestion(null);
                  question.send("reset");
                }}
              />
              <Choice label="Cancel" onClick={() => setQuestion(null)} />
            </>
          }
        />
      )}
      {question?.code === "result-choice" && (
        <Ask
          title="This match is finished"
          actions={
            <>
              <Choice
                label="Give the result to the new names"
                detail="The score stays and the standings are worked out again."
                strong
                onClick={() => {
                  setQuestion(null);
                  question.send("keep");
                }}
              />
              <Choice label="Cancel" onClick={() => setQuestion(null)} />
            </>
          }
        >
          In {formatName(tournament.format)} this changes who the points count for.
        </Ask>
      )}
    </Sheet>
  );
}

export function Choice({
  label,
  detail,
  strong = false,
  disabled = false,
  onClick,
}: {
  label: string;
  detail?: string;
  strong?: boolean;
  disabled?: boolean;
  onClick: () => void;
}) {
  return (
    <button
      onClick={onClick}
      disabled={disabled}
      className={`w-full rounded-xl px-4 py-3 text-left disabled:opacity-50 ${
        strong ? "bg-gold text-court-bg" : "border border-white/30 text-white"
      }`}
    >
      <span className="block font-display uppercase font-bold text-base">{label}</span>
      {detail && <span className={`block text-sm ${strong ? "text-court-bg/85" : "text-white/80"}`}>{detail}</span>}
    </button>
  );
}

/** A new name for one place, for the rest of the event. */
function Substitute({
  player,
  known,
  pairs,
  busy,
  error,
  onCancel,
  onSave,
}: {
  player: PlayerDTO;
  known: string[];
  pairs: boolean;
  busy: boolean;
  error: string | null;
  onCancel: () => void;
  onSave: (name: string) => void;
}) {
  const people = peopleInEntry(player.name);
  // A pair usually loses one of its two, so each half has its own box and the
  // one who did turn up does not have to be typed again.
  const two = pairs && people.length === 2;
  const [names, setNames] = useState<string[]>(two ? people : [""]);
  const name = names.map((n) => n.trim()).filter(Boolean).join(" / ");
  const ready = names.every((n) => n.trim()) && name !== people.join(" / ");

  return (
    <Ask
      title={two ? "Who is playing in this pair?" : `Who is in for ${player.name}?`}
      actions={
        <>
          <Choice label={busy ? "Saving…" : "Put them in"} strong disabled={!ready || busy} onClick={() => onSave(name)} />
          <Choice label="Cancel" disabled={busy} onClick={onCancel} />
        </>
      }
    >
      <p className="mb-3">They take over every match {two ? "this pair has" : `${player.name} has`} left.</p>
      <div className="flex flex-col gap-2">
        {names.map((n, i) => (
          <input
            key={i}
            value={n}
            autoFocus={!two}
            onChange={(e) => setNames((all) => all.map((x, k) => (k === i ? e.target.value : x)))}
            list="lineup-known-names"
            placeholder="Name"
            aria-label={two ? `Player ${i + 1} of the pair` : "New player"}
            autoCapitalize="words"
            autoCorrect="off"
            spellCheck={false}
            className="w-full rounded-xl border border-white/30 bg-court-bg px-4 py-3 text-base text-white"
          />
        ))}
      </div>
      <datalist id="lineup-known-names">
        {known.map((k) => (
          <option key={k} value={k} />
        ))}
      </datalist>
      {error && <p role="alert" className="text-live mt-2">{error}</p>}
    </Ask>
  );
}
