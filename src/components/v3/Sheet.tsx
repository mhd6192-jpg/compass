"use client";

import { useEffect, useRef } from "react";

/** Sheets that are open, the one on top last. Escape closes only that one. */
const stack: object[] = [];

/**
 * A full-screen panel over whatever is running.
 *
 * Full screen rather than a card in the middle, because these are used on a
 * phone at the side of a court, either way up: a card on a phone held sideways
 * leaves about four lines to read through. The title and the buttons stay put
 * and only the middle scrolls, so the way out is never off the screen.
 */
export default function Sheet({
  title,
  subtitle,
  onClose,
  closeLabel = "Close",
  busy = false,
  tabs,
  footer,
  children,
}: {
  title: string;
  subtitle?: string;
  onClose: () => void;
  closeLabel?: string;
  busy?: boolean;
  tabs?: React.ReactNode;
  footer?: React.ReactNode;
  children: React.ReactNode;
}) {
  const me = useRef({});
  useEffect(() => {
    const self = me.current;
    stack.push(self);
    // Otherwise a thumb that runs past the end of the sheet moves the page
    // underneath, which is somewhere else entirely when the sheet closes.
    document.body.style.overflow = "hidden";
    return () => {
      stack.splice(stack.indexOf(self), 1);
      if (stack.length === 0) document.body.style.overflow = "";
    };
  }, []);
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape" && !busy && stack[stack.length - 1] === me.current) onClose();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [busy, onClose]);

  return (
    <div role="dialog" aria-modal="true" aria-label={title} className="fixed inset-0 z-50 flex flex-col bg-court-bg">
      {/* The tabs go beside the title on a phone held sideways: a row of their
          own there costs a third of the names underneath. */}
      <header className="shrink-0 clear-notch clear-sides pb-3 land:pb-2 border-b border-court-line">
        <div className="mx-auto w-full max-w-4xl flex flex-wrap land:flex-nowrap items-center justify-between gap-3">
          <div className="min-w-0 flex-1 land:flex-none">
            <h2 className="font-display uppercase font-bold text-xl leading-tight">{title}</h2>
            {subtitle && <p className="text-white/80 text-sm land:hidden">{subtitle}</p>}
          </div>
          <button
            onClick={onClose}
            disabled={busy}
            className="shrink-0 land:order-3 rounded-xl border border-white/30 min-h-[2.75rem] px-5 font-display uppercase text-sm text-white disabled:opacity-50"
          >
            {closeLabel}
          </button>
          {tabs && <div className="w-full land:w-auto land:flex-1 land:order-2">{tabs}</div>}
        </div>
      </header>
      <div className="flex-1 min-h-0 overflow-y-auto overscroll-contain clear-sides">
        <div className="mx-auto w-full max-w-4xl py-4 flex flex-col gap-4">{children}</div>
      </div>
      {footer && (
        <footer className="shrink-0 border-t border-court-line bg-court-panel clear-sides safe-bottom">
          <div className="mx-auto w-full max-w-4xl py-3 land:py-2">{footer}</div>
        </footer>
      )}
    </div>
  );
}

/** The two or three views of one sheet. */
export function SheetTabs<T extends string>({
  tabs,
  value,
  onChange,
}: {
  tabs: Array<{ id: T; label: string }>;
  value: T;
  onChange: (id: T) => void;
}) {
  return (
    <div role="tablist" className="flex gap-2">
      {tabs.map((t) => (
        <button
          key={t.id}
          role="tab"
          aria-selected={t.id === value}
          onClick={() => onChange(t.id)}
          className={`flex-1 rounded-xl min-h-[2.75rem] px-2 font-display uppercase text-sm ${
            t.id === value ? "bg-gold text-court-bg font-bold" : "border border-court-line text-white/85"
          }`}
        >
          {t.label}
        </button>
      ))}
    </div>
  );
}

/** A question that has to be answered before anything else happens. */
export function Ask({ title, children, actions }: { title: string; children?: React.ReactNode; actions: React.ReactNode }) {
  return (
    <div role="alertdialog" aria-modal="true" aria-label={title} className="fixed inset-0 z-[60] bg-black/85 overflow-y-auto">
      <div className="min-h-full flex items-center justify-center p-4">
        <div className="w-full max-w-md rounded-3xl border border-gold/50 bg-court-panel p-5">
          <h3 className="font-display uppercase font-bold text-xl leading-tight">{title}</h3>
          {children && <div className="text-white/85 text-sm mt-2">{children}</div>}
          <div className="mt-4 flex flex-col gap-2">{actions}</div>
        </div>
      </div>
    </div>
  );
}
