"use client";

import { useEffect, useMemo, useState } from "react";
import OpeningDraw from "@/components/shared/OpeningDraw";
import PeoplePicker from "@/components/social/PeoplePicker";
import { countCarried, takesResults } from "@/lib/bracket/carry";
import { toPairs, toPeople } from "@/lib/bracket/entrants";
import { FORMAT_FAMILIES, defaultRoundsFor, describeField, formatName, formatSpec, formatsInFamily, maxRoundsFor } from "@/lib/bracket/formats";
import { tradeEntries } from "@/lib/bracket/opening";
import type { ScoringChoice } from "@/lib/bracket/scoringInput";
import { readField } from "@/lib/v3/readField";
import { postOnce } from "@/lib/v3/retry";
import { entrantWord, entrantsArePeople, isPointsRace, isRotatingPartners, matchFormatLabel, type TournamentFormat } from "@/lib/types";
import { useOrganiserStore } from "@/store/useOrganiserStore";
import { useV3Store } from "@/store/useV3Store";
import { Choice } from "./LineupBoard";
import Sheet, { Ask } from "./Sheet";

/**
 * Turning the running event into a different kind of draw.
 *
 * Twelve people signed up for an americano and nine came, or the round robin is
 * running late and two groups would fit. The names, the PIN, the courts and the
 * scoring are already right, so none of them should have to be typed again:
 * this starts from what is running and asks only what should be different.
 *
 * What happens to the results is said before the button, not after it.
 */

const points = (n: number): ScoringChoice => ({
  bestOfSets: 1,
  tiebreakMode: "race-to-16",
  raceTarget: n,
  serveEvery: 4,
  raceWinBy: 1,
  gamesPerSet: 0,
  goldenPoint: false,
});
const sets = (bestOfSets: number, gamesPerSet: number): ScoringChoice => ({
  bestOfSets,
  tiebreakMode: "standard",
  raceTarget: 0,
  serveEvery: 0,
  raceWinBy: 0,
  gamesPerSet,
  goldenPoint: false,
});

const SCORINGS: Array<{ id: string; label: string; scoring: ScoringChoice }> = [
  { id: "p11", label: "First to 11 points", scoring: points(11) },
  { id: "p16", label: "First to 16 points", scoring: points(16) },
  { id: "p21", label: "First to 21 points", scoring: points(21) },
  { id: "s4", label: "One short set, to 4", scoring: sets(1, 4) },
  { id: "s6", label: "One set, to 6", scoring: sets(1, 6) },
  { id: "b3", label: "Best of 3 sets", scoring: sets(3, 6) },
];

function Section({ title, hint, children }: { title: string; hint?: string; children: React.ReactNode }) {
  return (
    <section className="flex flex-col gap-2">
      <h3 className="font-display uppercase text-lg text-white">{title}</h3>
      {hint && <p className="text-white/80 text-sm -mt-1">{hint}</p>}
      {children}
    </section>
  );
}

const pill = (on: boolean) =>
  `rounded-xl min-h-[2.75rem] px-4 text-sm font-display uppercase ${on ? "bg-gold text-court-bg font-bold" : "border border-white/30 text-white"}`;

export default function ChangeDrawSheet({ onClose }: { onClose: () => void }) {
  const { tournament, matches } = useV3Store((s) => s.snapshot)!;
  const { pin, setPin } = useOrganiserStore();
  const running = tournament.format as TournamentFormat;

  const [format, setFormat] = useState<TournamentFormat>(running);
  const [discipline, setDiscipline] = useState<"singles" | "doubles">(tournament.discipline === "singles" ? "singles" : "doubles");
  const [names, setNames] = useState<string[] | null>(null);
  const [rounds, setRounds] = useState(0);
  const [thirdPlace, setThirdPlace] = useState(false);
  const [chosenScoring, setScoringId] = useState<string | null>(null);
  const [picking, setPicking] = useState(false);
  const [asking, setAsking] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [done, setDone] = useState<{ carried: number; archived: boolean } | null>(null);

  useEffect(() => {
    let gone = false;
    readField()
      .then((d) => {
        if (!gone) setNames(d.players.filter((p) => !p.withdrawn).map((p) => p.name));
      })
      .catch(() => !gone && setError("Could not read who is playing. Close this and try again."));
    return () => {
      gone = true;
    };
  }, []);

  const people = entrantsArePeople(format, discipline);
  const word = entrantWord(format, discipline);
  const words = entrantWord(format, discipline, true);

  /** Pairs become people and people become pairs, so nobody is typed twice. */
  function switchTo(nextFormat: TournamentFormat, nextDiscipline: "singles" | "doubles") {
    const next = entrantsArePeople(nextFormat, nextDiscipline);
    if (next !== people) setNames((list) => list && (next ? toPeople(list) : toPairs(list)));
    setFormat(nextFormat);
    setDiscipline(nextDiscipline);
    setRounds(0);
    setError(null);
  }

  const filled = useMemo(() => (names ?? []).map((n) => n.trim()).filter(Boolean), [names]);
  const field = describeField(format, filled.length);
  const doubled = filled.find((n, i) => filled.findIndex((x) => x.toLowerCase() === n.toLowerCase()) !== i);
  const rotating = isRotatingPartners(format);
  // A rotating evening is many short matches. Best of three sets, carried over
  // from the draw before, would be a round an hour — so it starts on points,
  // the way the setup form does, until somebody says otherwise.
  const scoringId = chosenScoring ?? (rotating && !isPointsRace(tournament.tiebreakMode) ? "p16" : "keep");
  const most = maxRoundsFor(format, filled.length);
  const suggested = field.ok ? defaultRoundsFor(format, filled.length) : 0;
  const playing = rounds || suggested;

  const played = useMemo(
    () =>
      matches
        .filter((m) => m.player1 && m.player2 && (m.status === "completed" || m.state.totalPoints > 0))
        .map((m) => ({ side1: m.player1!.name, side2: m.player2!.name, over: m.status === "completed" })),
    [matches]
  );
  const over = played.filter((m) => m.over);
  const crossing = takesResults(format) && !isRotatingPartners(running) && scoringId === "keep";
  const keeping = crossing ? countCarried(over, format, filled) : 0;
  const openNow = played.filter((m) => !m.over);
  const cutOff = openNow.length - (crossing ? countCarried(openNow, format, filled) : 0);

  const outcome =
    over.length === 0
      ? cutOff > 0 ? "" : "No match has finished yet, so nothing is lost."
      : keeping === over.length
        ? `All ${over.length} result${over.length === 1 ? "" : "s"} so far come across.`
        : keeping > 0
          ? `${keeping} of ${over.length} results come across. The evening so far is saved in Past events first.`
          : `The new draw starts from zero. The ${over.length} result${over.length === 1 ? "" : "s"} so far ${over.length === 1 ? "is" : "are"} saved in Past events first.`;
  const ready = field.ok && !doubled && !!pin.trim() && !busy;

  async function change() {
    setAsking(false);
    setBusy(true);
    setError(null);
    const out = await postOnce<{ carried: number; archivedId: string | null }>("/api/draw/change", {
      pin: pin.trim(),
      format,
      names: filled,
      discipline: rotating ? undefined : discipline,
      amRounds: rotating ? playing : 0,
      thirdPlace,
      scoring: SCORINGS.find((s) => s.id === scoringId)?.scoring,
    });
    if (out.kind === "offline") {
      // The reply was lost, which says nothing about the change. Ask.
      const now = await readField().catch(() => null);
      setBusy(false);
      useV3Store.getState().refresh();
      if (format !== running && now?.format === format) setDone({ carried: 0, archived: false });
      else if (format !== running && now?.format === running) setError("The connection dropped and nothing has changed. Try again.");
      else setError("The connection dropped. Look at the courts before trying again: the change may have gone through.");
      return;
    }
    setBusy(false);
    if (out.kind === "rejected") {
      setError(out.error);
      return;
    }
    setDone({ carried: out.data.carried, archived: !!out.data.archivedId });
    useV3Store.getState().refresh();
  }

  if (done) {
    return (
      <Sheet title="The draw has changed" onClose={onClose} closeLabel="Done">
        <div className="rounded-2xl border border-gold/60 bg-gold/10 p-5">
          <p className="font-display uppercase font-bold text-2xl text-gold">{formatSpec(format).title}</p>
          <p className="text-white text-base mt-2">
            {filled.length} {words} are in, and the first matches are on court.
            {done.carried > 0 && ` ${done.carried} result${done.carried === 1 ? "" : "s"} came across.`}
            {done.archived && " The evening before the change is in Past events."}
          </p>
          <p className="text-white/85 text-sm mt-2">Coaches keep their PIN. Their phones and the TVs change by themselves.</p>
        </div>
      </Sheet>
    );
  }

  return (
    <Sheet
      title="Change the type of draw"
      subtitle={`Running now: ${formatName(running)}`}
      onClose={onClose}
      closeLabel="Cancel"
      busy={busy}
      footer={
        <div className="flex flex-col gap-2">
          {error && <p role="alert" className="text-live text-sm">{error}</p>}
          <div className="flex gap-2">
            <input
              type="password"
              inputMode="numeric"
              autoComplete="off"
              value={pin}
              onChange={(e) => setPin(e.target.value)}
              placeholder="Organiser PIN"
              aria-label="Organiser PIN"
              className="flex-1 min-w-0 rounded-xl border border-white/30 bg-court-bg px-4 text-base"
            />
            <button
              disabled={!ready}
              onClick={() => setAsking(true)}
              className="flex-1 rounded-xl bg-gold text-court-bg font-display uppercase font-bold text-base min-h-[3.25rem] px-3 disabled:opacity-50"
            >
              {busy ? "Changing…" : "Change the draw"}
            </button>
          </div>
        </div>
      }
    >
      <Section title="1. Type of draw">
        {FORMAT_FAMILIES.map((family) => (
          <div key={family.key} className="flex flex-col gap-2">
            <p className="text-gold text-sm font-display uppercase mt-1">{family.title}</p>
            <div className="grid grid-cols-2 sm:grid-cols-3 land:grid-cols-3 gap-2">
              {formatsInFamily(family.key).map(({ id, spec }) => (
                <button
                  key={id}
                  aria-pressed={format === id}
                  // Pairs are split into people as the type changes, so the
                  // people have to be here first.
                  disabled={!names}
                  onClick={() => switchTo(id, discipline)}
                  className={`rounded-xl border-2 px-3 min-h-[3.25rem] py-2 text-left ${
                    format === id ? "border-gold bg-gold/15" : "border-court-line bg-court-panel"
                  }`}
                >
                  <span className="block font-display uppercase font-semibold text-base leading-tight">{spec.title}</span>
                  {id === running && <span className="block text-gold text-sm">Running now</span>}
                </button>
              ))}
            </div>
          </div>
        ))}
        <p className="text-white/85 text-sm">{formatSpec(format).blurb}</p>
      </Section>

      <Section title={`2. Who is in it (${filled.length})`}>
        {!rotating && (
          <div className="flex gap-2">
            <button aria-pressed={discipline === "doubles"} onClick={() => switchTo(format, "doubles")} className={`flex-1 ${pill(discipline === "doubles")}`}>
              Pairs
            </button>
            <button aria-pressed={discipline === "singles"} onClick={() => switchTo(format, "singles")} className={`flex-1 ${pill(discipline === "singles")}`}>
              One a side
            </button>
          </div>
        )}
        {!names ? (
          <p className="text-white/80">Loading…</p>
        ) : (
          <div className="grid gap-2 sm:grid-cols-2 land:grid-cols-2">
            {names.map((n, i) => (
              <div key={i} className="flex items-center gap-1 rounded-xl border border-court-line bg-court-panel pl-3 min-w-0">
                <span className="w-6 shrink-0 text-white/75 text-sm tabular-nums">{i + 1}</span>
                <input
                  value={n}
                  onChange={(e) => setNames(names.map((x, k) => (k === i ? e.target.value : x)))}
                  aria-label={`${word} ${i + 1}`}
                  placeholder={people ? "Name" : "Name / Name"}
                  autoCapitalize="words"
                  autoCorrect="off"
                  spellCheck={false}
                  className="flex-1 min-w-0 bg-transparent py-3 text-base outline-none"
                />
                <button
                  onClick={() => setNames(names.filter((_, k) => k !== i))}
                  aria-label={`Take out ${n || `${word} ${i + 1}`}`}
                  className="shrink-0 w-12 h-12 text-2xl text-white/80"
                >
                  ×
                </button>
              </div>
            ))}
          </div>
        )}
        <div className="flex gap-2">
          <button onClick={() => setNames([...(names ?? []), ""])} className={`flex-1 ${pill(false)}`}>
            + Add a {word}
          </button>
          <button onClick={() => setPicking(true)} className={`flex-1 ${pill(false)}`}>
            Pick from the social list
          </button>
        </div>
        <p className={`text-sm ${field.ok && !doubled ? "text-white/85" : "text-live"}`}>
          {!names ? "" : doubled ? `${doubled} is in the list twice. Give one of them a surname, or take one out.` : field.message}
        </p>
      </Section>

      {field.ok && (
        <Section title="3. The first matches">
          <OpeningDraw format={format} names={filled} onTrade={(a, b) => setNames(tradeEntries(filled, a, b))} />
        </Section>
      )}

      {field.ok && rotating && (
        <Section title="4. Rounds" hint={most ? `Up to ${most} before anybody has to repeat a partner.` : undefined}>
          <div className="flex items-center gap-3">
            <button aria-label="One round fewer" disabled={playing <= 1} onClick={() => setRounds(playing - 1)} className={`w-14 text-2xl ${pill(false)} disabled:opacity-40`}>
              −
            </button>
            <span className="font-display font-bold tabular-nums text-3xl w-12 text-center">{playing}</span>
            <button aria-label="One round more" disabled={playing >= 30} onClick={() => setRounds(playing + 1)} className={`w-14 text-2xl ${pill(false)} disabled:opacity-40`}>
              +
            </button>
          </div>
        </Section>
      )}
      {field.ok && format === "two-group" && (
        <Section title="4. Third place">
          <button aria-pressed={thirdPlace} onClick={() => setThirdPlace(!thirdPlace)} className={pill(thirdPlace)}>
            {thirdPlace ? "✓ The beaten semifinalists play for third" : "Add a match for third place"}
          </button>
        </Section>
      )}

      <Section title={field.ok && (rotating || format === "two-group") ? "5. Scoring" : "4. Scoring"}>
        <div className="grid gap-2 sm:grid-cols-2 land:grid-cols-3">
          <button aria-pressed={scoringId === "keep"} onClick={() => setScoringId("keep")} className={pill(scoringId === "keep")}>
            As it is: {matchFormatLabel(tournament.bestOfSets, tournament)}
          </button>
          {SCORINGS.map((s) => (
            <button key={s.id} aria-pressed={scoringId === s.id} onClick={() => setScoringId(s.id)} className={pill(scoringId === s.id)}>
              {s.label}
            </button>
          ))}
        </div>
      </Section>

      <div className="rounded-2xl border border-court-line bg-court-panel2 p-4 text-base">
        {outcome && <p>{outcome}</p>}
        {cutOff > 0 && (
          <p className="text-gold mt-1">
            {cutOff === 1 ? "The match on court now stops" : `${cutOff} matches on court now stop`} and {cutOff === 1 ? "its" : "their"} points are not kept.
            Finish {cutOff === 1 ? "it" : "them"} first if you want {cutOff === 1 ? "it" : "them"} to count.
          </p>
        )}
      </div>

      {asking && (
        <Ask
          title={format === running ? "Draw it again?" : `Change to ${formatName(format)}?`}
          actions={
            <>
              <Choice label="Yes, change it now" strong onClick={() => void change()} />
              <Choice label="Not yet" onClick={() => setAsking(false)} />
            </>
          }
        >
          <p>
            {filled.length} {words}, starting now on every court. {outcome}
          </p>
          {cutOff > 0 && <p className="text-gold mt-2">Points on {cutOff === 1 ? "a match" : `${cutOff} matches`} still being played are not kept.</p>}
        </Ask>
      )}

      {picking && (
        <Sheet title="Pick people" subtitle="From the club's socials" onClose={() => setPicking(false)} closeLabel="Back">
          <PeoplePicker
            taken={filled}
            actions={({ people: chosen }) => (
              <button
                disabled={chosen.length === 0}
                onClick={() => {
                  const fresh = chosen.map((p) => p.name);
                  setNames([...filled, ...(people ? fresh : toPairs(fresh))]);
                  setPicking(false);
                }}
                className="w-full rounded-xl bg-gold text-court-bg font-display uppercase font-bold text-base min-h-[3.25rem] disabled:opacity-50"
              >
                {chosen.length ? `Add ${chosen.length}${people ? "" : ", in pairs"}` : "Pick people to add them"}
              </button>
            )}
          />
        </Sheet>
      )}
    </Sheet>
  );
}
