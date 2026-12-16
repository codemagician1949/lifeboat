import { API } from "./api";
import { setFx } from "./format";

type Quote = { ngnPerUsd: number; source: "live" | "cached" | "fallback"; sources: { name: string; rate: number; asOf: string }[]; divergent: boolean; fetchedAt: string | null };

/** Load the USD→NGN display rate once per hour from the API (GET /fx). */
export async function loadFx() {
  try {
    const r = await fetch(`${API}/fx`, { signal: AbortSignal.timeout(10_000) });
    if (!r.ok) return;
    const q = (await r.json()) as Quote;
    if (!(q.ngnPerUsd > 0)) return;
    const detail =
      q.source === "fallback"
        ? "built-in fallback rate (live sources unreachable)"
        : `median of ${q.sources.map((s) => `${s.name} ${s.rate.toFixed(2)}`).join(", ")}${q.divergent ? " (sources disagree by >5%)" : ""}; fetched ${q.fetchedAt ?? "?"}`;
    setFx({ ngnPerUsd: q.ngnPerUsd, source: q.source === "fallback" ? "fallback" : "live", detail });
  } catch {
    /* keep the current rate */
  }
}

let started = false;
export function startFx() {
  if (started) return;
  started = true;
  void loadFx();
  setInterval(() => void loadFx(), 60 * 60 * 1000);
}
