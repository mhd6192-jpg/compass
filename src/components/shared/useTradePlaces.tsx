"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";

/**
 * Picking up a name and putting it where another one is.
 *
 * Two ways to do the same thing, because one of them always fails somebody:
 *
 *   Drag     with a mouse at once; with a finger after a short hold, so a list
 *            of names can still be scrolled by dragging on the names.
 *   Tap      one name, then the other. Works with gloves, with a keyboard, and
 *            when the two are a screen apart.
 *
 * Built on pointer events rather than the browser's own drag and drop, which
 * does not exist on phones — and a phone at the side of a court is where this
 * is used.
 */

/** How long a finger rests on a name before it lifts off the page. */
const HOLD_MS = 170;
/** A finger that moves this far first was scrolling. */
const SCROLL_SLOP = 9;
/** How far a mouse moves before a click becomes a drag. */
const MOUSE_SLOP = 5;
/** Dragging this close to the top or bottom scrolls the list. */
const EDGE = 90;

function scrollParent(el: Element | null): Element {
  for (let p = el?.parentElement; p; p = p.parentElement) {
    const o = getComputedStyle(p).overflowY;
    if ((o === "auto" || o === "scroll") && p.scrollHeight > p.clientHeight) return p;
  }
  return document.scrollingElement ?? document.documentElement;
}

export interface TradePlaces {
  /** Spread onto each name's button. `place` is anything unique to that spot. */
  chip: (place: string) => {
    "data-place": string;
    onPointerDown: (e: React.PointerEvent) => void;
    onClick: () => void;
    onContextMenu: (e: React.MouseEvent) => void;
    "aria-pressed": boolean;
  };
  /** Lifted, by drag or by tap. */
  held: string | null;
  /** What it would land on if let go now. */
  over: string | null;
  release: () => void;
  /** The name under the finger. Render it once, anywhere. */
  ghost: React.ReactNode;
}

export function useTradePlaces({
  onTrade,
  labelOf,
  disabled = false,
}: {
  onTrade: (from: string, to: string) => void;
  labelOf: (place: string) => string;
  disabled?: boolean;
}): TradePlaces {
  const [picked, setPicked] = useState<string | null>(null);
  const [dragging, setDragging] = useState<string | null>(null);
  const [over, setOver] = useState<string | null>(null);
  const ghostRef = useRef<HTMLDivElement>(null);
  const at = useRef({ x: 0, y: 0 });
  /** A drag ends in a click on the thing it started on. This swallows that one. */
  const justDragged = useRef(false);
  const stop = useRef<(() => void) | null>(null);

  useEffect(() => () => stop.current?.(), []);

  const trade = useRef(onTrade);
  trade.current = onTrade;

  const begin = useCallback(
    (place: string, e: React.PointerEvent) => {
      if (disabled || (e.pointerType === "mouse" && e.button !== 0)) return;
      stop.current?.();
      const el = e.currentTarget;
      const start = { x: e.clientX, y: e.clientY };
      at.current = start;
      const byTouch = e.pointerType !== "mouse";
      let live = false;
      let target: string | null = null;
      let frame = 0;
      const scroller = scrollParent(el);

      const paint = () => {
        if (ghostRef.current) {
          ghostRef.current.style.transform = `translate(${at.current.x}px, ${at.current.y}px) translate(-50%, -115%) rotate(-2deg)`;
        }
        const h = window.innerHeight;
        const y = at.current.y;
        const by = y < EDGE ? -(EDGE - y) / 7 : y > h - EDGE ? (y - (h - EDGE)) / 7 : 0;
        if (by) scroller.scrollTop += by;
        const hit = document.elementFromPoint(at.current.x, at.current.y)?.closest<HTMLElement>("[data-place]");
        const next = hit?.dataset.place && hit.dataset.place !== place ? hit.dataset.place : null;
        if (next !== target) {
          target = next;
          setOver(next);
          if (next && byTouch) navigator.vibrate?.(8);
        }
        frame = requestAnimationFrame(paint);
      };
      const lift = () => {
        live = true;
        setPicked(null);
        setDragging(place);
        if (byTouch) navigator.vibrate?.(18);
        frame = requestAnimationFrame(paint);
      };
      const hold = byTouch ? window.setTimeout(lift, HOLD_MS) : 0;

      const move = (ev: PointerEvent) => {
        at.current = { x: ev.clientX, y: ev.clientY };
        if (live) return;
        const far = Math.hypot(ev.clientX - start.x, ev.clientY - start.y);
        if (byTouch && far > SCROLL_SLOP) done();
        else if (!byTouch && far > MOUSE_SLOP) lift();
      };
      // Once a name has been lifted the page must stay still under it. This has
      // to be a real listener: React's are passive and cannot refuse a scroll.
      const pin = (ev: TouchEvent) => {
        if (live) ev.preventDefault();
      };
      const up = () => {
        const drop = live ? target : null;
        if (live) {
          justDragged.current = true;
          window.setTimeout(() => (justDragged.current = false), 60);
        }
        done();
        if (drop) trade.current(place, drop);
      };
      const done = () => {
        window.clearTimeout(hold);
        cancelAnimationFrame(frame);
        window.removeEventListener("pointermove", move);
        window.removeEventListener("pointerup", up);
        window.removeEventListener("pointercancel", done);
        document.removeEventListener("touchmove", pin);
        stop.current = null;
        setDragging(null);
        setOver(null);
      };
      window.addEventListener("pointermove", move);
      window.addEventListener("pointerup", up);
      window.addEventListener("pointercancel", done);
      document.addEventListener("touchmove", pin, { passive: false });
      stop.current = done;
    },
    [disabled]
  );

  const tap = (place: string) => {
    if (disabled || justDragged.current) return;
    if (picked === null) setPicked(place);
    else if (picked === place) setPicked(null);
    else {
      setPicked(null);
      trade.current(picked, place);
    }
  };

  const held = dragging ?? picked;
  return {
    chip: (place) => ({
      "data-place": place,
      onPointerDown: (e) => begin(place, e),
      onClick: () => tap(place),
      // A long press opens a menu on Android, over the name being moved.
      onContextMenu: (e) => e.preventDefault(),
      "aria-pressed": held === place,
    }),
    held,
    over,
    release: () => setPicked(null),
    ghost:
      dragging && typeof document !== "undefined"
        ? createPortal(
            <div
              ref={ghostRef}
              aria-hidden
              className="fixed left-0 top-0 z-[80] pointer-events-none rounded-2xl bg-gold text-court-bg font-display uppercase font-bold text-lg px-5 py-3 shadow-[0_18px_50px_rgba(0,0,0,0.6)] whitespace-nowrap"
              style={{ transform: `translate(${at.current.x}px, ${at.current.y}px) translate(-50%, -115%) rotate(-2deg)` }}
            >
              {labelOf(dragging)}
            </div>,
            document.body
          )
        : null,
  };
}

/** A name that can be picked up. */
export function NameChip({
  place,
  trade,
  name,
  note,
  muted = false,
  align = "left",
}: {
  place: string;
  trade: TradePlaces;
  name: string;
  /** Where they are, or why they cannot be used. */
  note?: string;
  muted?: boolean;
  align?: "left" | "center";
}) {
  const held = trade.held === place;
  const target = trade.over === place;
  return (
    <button
      type="button"
      {...trade.chip(place)}
      className={`w-full min-h-[3rem] rounded-xl border-2 px-3 py-2 select-none [-webkit-touch-callout:none] touch-pan-y cursor-grab active:cursor-grabbing transition-colors ${
        align === "center" ? "text-center" : "text-left"
      } ${
        held
          ? "border-gold bg-gold/20 text-gold"
          : target
          ? "border-gold border-dashed bg-gold/10 text-white"
          : trade.held
          ? "border-white/35 bg-white/[0.06] text-white"
          : "border-court-line bg-court-panel2 text-white hover:border-white/40"
      } ${muted ? "opacity-60" : ""}`}
    >
      <span className="block font-display uppercase font-semibold text-base leading-tight break-words">{name}</span>
      {note && <span className="block text-xs text-white/70 mt-0.5">{note}</span>}
    </button>
  );
}
