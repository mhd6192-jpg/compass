"use client";

import { useEffect, useState } from "react";
import { QRCodeSVG } from "qrcode.react";

/**
 * How players find their own card.
 *
 * The origin has to be read at runtime — the venue reaches this over whatever
 * address the TV happens to be on (a Vercel URL, a laptop on the local
 * network), and a hardcoded link would send everyone somewhere unreachable.
 */
export default function PlayerQr({
  size = "min(6vw, 11vh)",
  stacked = false,
}: {
  /** A share of the screen: a code in pixels is a postage stamp on a big television. */
  size?: string;
  /** Words under the code instead of beside it, for a tall narrow panel. */
  stacked?: boolean;
}) {
  const [url, setUrl] = useState<string | null>(null);

  useEffect(() => {
    setUrl(`${window.location.origin}/v3/player`);
  }, []);

  if (!url) return null;

  return (
    <div className={`min-w-0 flex items-center gap-[1vw] ${stacked ? "flex-col text-center" : ""}`}>
      <div className="bg-white rounded-xl p-[0.5vw] shrink-0">
        <QRCodeSVG value={url} style={{ width: size, height: size, display: "block" }} bgColor="#ffffff" fgColor="#05070d" />
      </div>
      <div className="min-w-0 max-w-full">
        <p
          className="font-display uppercase tracking-wide text-gold"
          style={{ fontSize: "clamp(0.75rem, 1.2vw, 1.4rem)" }}
        >
          Players
        </p>
        <p className="font-display uppercase text-white/80" style={{ fontSize: "clamp(0.75rem, 1.3vw, 1.5rem)" }}>
          Scan for your court
        </p>
        <p className="text-white/65 truncate" style={{ fontSize: "clamp(0.6875rem, 0.95vw, 1.1rem)" }}>
          {url.replace(/^https?:\/\//, "")}
        </p>
      </div>
    </div>
  );
}
