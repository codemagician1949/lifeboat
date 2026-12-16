/** Display only. NGN uses a fixed approximate rate, clearly labelled in the UI. */
export const NGN_PER_USD = Number(import.meta.env.VITE_NGN_PER_USD ?? 1550);
export const usd = (v: number | null | undefined, digits = 2) =>
  v == null ? "—" : v.toLocaleString("en-US", { style: "currency", currency: "USD", minimumFractionDigits: digits, maximumFractionDigits: digits });
export const ngn = (v: number | null | undefined) =>
  v == null ? "—" : "₦" + Math.round(v * NGN_PER_USD).toLocaleString("en-NG");
export const usd7 = (v: bigint | string | number | null | undefined) => (v == null ? null : Number(v) / 1e7);
export const short = (a?: string, n = 4) => (a ? `${a.slice(0, n)}…${a.slice(-n)}` : "");
export const xlm = (stroops: bigint | number | string) => (Number(stroops) / 1e7).toLocaleString("en-US", { maximumFractionDigits: 2 });
export const explorer = (hash: string) => `https://stellar.expert/explorer/testnet/tx/${hash}`;
export const contractLink = (id: string) => `https://stellar.expert/explorer/testnet/contract/${id}`;
export function countdown(untilSec: number, now = Date.now() / 1000) {
  const s = Math.max(0, Math.floor(untilSec - now));
  const h = Math.floor(s / 3600), m = Math.floor((s % 3600) / 60), sec = s % 60;
  if (h >= 72) return `${Math.floor(h / 24)}d ${h % 24}h`;
  return s === 0 ? "ready" : h > 0 ? `${h}h ${String(m).padStart(2, "0")}m` : `${m}m ${String(sec).padStart(2, "0")}s`;
}
