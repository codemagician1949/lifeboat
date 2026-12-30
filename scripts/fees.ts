/**
 * `bun run fees`: what the last testnet demo cost, recomputed from Horizon.
 *
 * Reads every transaction hash in deployments/testnet-demo.json, asks Horizon for the
 * fee each one actually charged, and prints a per-scene table plus the total. No keys,
 * nothing written: anyone can rerun it and get the same numbers.
 */
import demo from "../deployments/testnet-demo.json";

const HORIZON = process.env.HORIZON_URL ?? "https://horizon-testnet.stellar.org";
const STROOPS = 10_000_000;

type Scene = { scene: string } & Record<string, unknown>;
const hashesIn = (v: unknown): string[] => JSON.stringify(v).match(/\b[0-9a-f]{64}\b/g) ?? [];

const seen = new Set<string>();
const rows: { scene: string; hash: string; stroops: number }[] = [];
for (const s of demo.scenes as Scene[]) {
  for (const hash of hashesIn(s)) {
    if (seen.has(hash)) continue;
    seen.add(hash);
    const res = await fetch(`${HORIZON}/transactions/${hash}`);
    if (!res.ok) throw new Error(`Horizon ${res.status} for ${hash}`);
    const tx = (await res.json()) as { fee_charged: string };
    rows.push({ scene: s.scene, hash, stroops: Number(tx.fee_charged) });
  }
}

const usd = Number(demo.xlmUsd);
const fmt = (st: number) => `${(st / STROOPS).toFixed(7)} XLM (≈ $${((st / STROOPS) * usd).toFixed(4)})`;
console.log(`Demo of ${demo.ranAt} · XLM = $${usd} (price recorded by the demo run)\n`);
for (const r of rows) console.log(`  ${r.hash.slice(0, 8)}  ${fmt(r.stroops).padEnd(30)}  ${r.scene.slice(0, 70)}`);
const total = rows.reduce((a, r) => a + r.stroops, 0);
console.log(`\nTOTAL: ${rows.length} transactions, ${fmt(total)}`);
