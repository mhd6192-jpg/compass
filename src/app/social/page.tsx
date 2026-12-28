"use client";

import { useEffect, useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import ClubLogo from "@/components/shared/ClubLogo";
import PeoplePicker from "@/components/social/PeoplePicker";
import { readField, type FieldNow } from "@/lib/v3/readField";
import { useOrganiserStore, type Handover } from "@/store/useOrganiserStore";

/**
 * The social section: who is registered, who has been before, and one button
 * that turns them into a draw or adds them to the one already running.
 */
export default function SocialPage() {
  const router = useRouter();
  const pin = useOrganiserStore((s) => s.pin);
  const setHandover = useOrganiserStore((s) => s.setHandover);
  const [field, setField] = useState<FieldNow | null>(null);
  const [busy, setBusy] = useState(false);
  const [note, setNote] = useState<{ good: boolean; text: string } | null>(null);

  const load = () =>
    readField()
      .then(setField)
      .catch(() => {});
  useEffect(() => {
    void load();
  }, []);

  const running = field?.status === "active";
  const inDraw = running ? field!.players.filter((p) => !p.withdrawn).map((p) => p.name) : [];

  async function addToRunning(picked: Handover, clear: () => void) {
    setBusy(true);
    setNote(null);
    const added: string[] = [];
    let refused: string | null = null;
    // One at a time and stopping at the first refusal: each one changes the
    // field the next is judged against.
    for (const p of picked.people) {
      const res = await fetch("/api/field", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action: "add", name: p.name, pin }),
      }).catch(() => null);
      if (!res?.ok) {
        const said = await res?.json().catch(() => null);
        refused = `${p.name} was not added: ${said?.error ?? "no connection. Try again in a moment."}`;
        break;
      }
      added.push(p.name);
    }
    setBusy(false);
    if (!refused) clear();
    setNote({
      good: !refused,
      text: [added.length ? `${added.join(", ")} ${added.length === 1 ? "is" : "are"} in the draw.` : "", refused ?? ""].filter(Boolean).join(" "),
    });
    void load();
  }

  return (
    <main className="min-h-[100svh] clear-sides">
      <div className="mx-auto w-full max-w-5xl flex flex-col gap-5 pb-4">
        <header className="clear-notch flex items-center justify-between gap-3">
          <div className="flex items-center gap-3 min-w-0">
            <ClubLogo size={36} stacked={false} />
            <div className="min-w-0">
              <h1 className="font-display uppercase font-bold text-3xl land:text-2xl leading-none">Social</h1>
              <p className="text-white/85 text-sm mt-1 land:hidden">Pick who is playing. No typing.</p>
            </div>
          </div>
          <Link href="/" className="shrink-0 rounded-xl border border-white/30 min-h-[2.75rem] px-4 flex items-center font-display uppercase text-sm">
            Home
          </Link>
        </header>

        <PeoplePicker
          taken={inDraw}
          actions={(picked, clear) => {
            const n = picked.people.length;
            return (
              <div className="flex flex-col gap-2">
                {note && <p role="status" className={`text-sm ${note.good ? "text-gold" : "text-live"}`}>{note.text}</p>}
                {running && field?.refusals.add && n > 0 && <p className="text-white/85 text-sm">{field.refusals.add}</p>}
                {running ? (
                  <div className="flex gap-2">
                    <button
                      disabled={n === 0 || busy || !!field?.refusals.add}
                      onClick={() => void addToRunning(picked, clear)}
                      className="flex-[2] rounded-xl bg-gold text-court-bg font-display uppercase font-bold text-base min-h-[3.25rem] px-3 disabled:opacity-50"
                    >
                      {busy ? "Adding…" : n ? `Add ${n} to the running draw` : "Pick people to add them"}
                    </button>
                    <Link
                      href="/v3/control"
                      className="flex-1 rounded-xl border border-white/30 min-h-[3.25rem] px-3 flex items-center justify-center text-center font-display uppercase text-sm"
                    >
                      Control room
                    </Link>
                  </div>
                ) : (
                  <button
                    disabled={n === 0}
                    onClick={() => {
                      setHandover(picked);
                      router.push("/setup");
                    }}
                    className="rounded-xl bg-gold text-court-bg font-display uppercase font-bold text-lg min-h-[3.25rem] px-3 disabled:opacity-50"
                  >
                    {n ? `Make a draw with ${n} ${n === 1 ? "person" : "people"}` : "Pick people to make a draw"}
                  </button>
                )}
              </div>
            );
          }}
        />
      </div>
    </main>
  );
}
