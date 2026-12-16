/**
 * USD → NGN for display only. Money never moves on this number: caps and
 * delays are priced in USD on-chain by price-guard. The naira figure in the
 * app is a convenience for people who think in naira.
 *
 * Two free, keyless public sources are read and their median is used:
 *   - open.er-api.com (ExchangeRate-API open access, daily)
 *   - @fawazahmed0/currency-api via jsDelivr (daily)
 * A rate is accepted only if it is a finite number between 100 and 100,000
 * (a sanity band). The median of the accepted rates is used; if they differ
 * by more than 5% the quote is flagged `divergent` so the app can say so.
 * Results are cached for an hour; on
 * failure the last good rate is kept, and before any success the
 * NGN_PER_USD env value (default 1385) is used and labelled "fallback".
 */
export type FxQuote = {
  ngnPerUsd: number;
  source: "live" | "cached" | "fallback";
  sources: { name: string; rate: number; asOf: string }[];
  divergent: boolean;
  fetchedAt: string | null;
};

type Fetch = (url: string) => Promise<{ ok: boolean; json(): Promise<unknown> }>;

export const FX_SOURCES: { name: string; url: string; parse: (j: any) => { rate: number; asOf: string } }[] = [
  {
    name: "open.er-api.com",
    url: "https://open.er-api.com/v6/latest/USD",
    parse: (j) => ({ rate: Number(j?.rates?.NGN), asOf: String(j?.time_last_update_utc ?? "") }),
  },
  {
    name: "currency-api (jsDelivr)",
    url: "https://cdn.jsdelivr.net/npm/@fawazahmed0/currency-api@latest/v1/currencies/usd.json",
    parse: (j) => ({ rate: Number(j?.usd?.ngn), asOf: String(j?.date ?? "") }),
  },
];

export const saneRate = (r: number) => Number.isFinite(r) && r >= 100 && r <= 100_000;

export function median(xs: number[]): number {
  const s = [...xs].sort((a, b) => a - b);
  const m = Math.floor(s.length / 2);
  return s.length % 2 ? s[m]! : (s[m - 1]! + s[m]!) / 2;
}

export class Fx {
  private last: FxQuote | null = null;
  private inflight: Promise<FxQuote> | null = null;
  constructor(
    private readonly fetcher: Fetch = (u) => fetch(u, { signal: AbortSignal.timeout(8000) }),
    private readonly ttlMs = 60 * 60 * 1000,
    private readonly fallback = Number(process.env.NGN_PER_USD ?? 1385),
    private readonly now: () => number = Date.now,
  ) {}

  async quote(): Promise<FxQuote> {
    if (this.last?.fetchedAt && this.now() - Date.parse(this.last.fetchedAt) < this.ttlMs) return { ...this.last, source: "cached" };
    this.inflight ??= this.refresh().finally(() => (this.inflight = null));
    return this.inflight;
  }

  private async refresh(): Promise<FxQuote> {
    const got = await Promise.all(
      FX_SOURCES.map(async (s) => {
        try {
          const r = await this.fetcher(s.url);
          if (!r.ok) return null;
          const p = s.parse(await r.json());
          return saneRate(p.rate) ? { name: s.name, ...p } : null;
        } catch {
          return null;
        }
      }),
    );
    const ok = got.filter((x): x is { name: string; rate: number; asOf: string } => x != null);
    if (ok.length === 0) {
      if (this.last) return { ...this.last, source: "cached" };
      return { ngnPerUsd: this.fallback, source: "fallback", sources: [], divergent: false, fetchedAt: null };
    }
    const rates = ok.map((s) => s.rate);
    const m = median(rates);
    const divergent = Math.max(...rates) / Math.min(...rates) > 1.05;
    this.last = { ngnPerUsd: Math.round(m * 100) / 100, source: "live", sources: ok, divergent, fetchedAt: new Date(this.now()).toISOString() };
    return this.last;
  }
}
