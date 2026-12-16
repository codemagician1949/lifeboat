/**
 * Multi-part QR transport for air-gapped guardian responses. An ML-DSA-65
 * public key plus signature is ~7 KB of binary (~9.6 KB as text): more than one
 * QR code can hold. Split it into numbered parts that can be scanned in any
 * order, each carrying a short checksum of the whole message so parts from
 * two different responses never mix.
 *
 *   LB1:<msgId>:<i>/<n>:<chunk>
 */
import { sha256 } from "@noble/hashes/sha2.js";

const PREFIX = "LB1";
const idOf = (text: string) =>
  Array.from(sha256(new TextEncoder().encode(text)).slice(0, 4), (b) => b.toString(16).padStart(2, "0")).join("");

/** Splits `text` into parts of at most `size` payload characters (default fits a version-25 QR comfortably). */
export function qrParts(text: string, size = 1_000): string[] {
  if (size < 16) throw new Error("part size too small");
  const id = idOf(text);
  const n = Math.max(1, Math.ceil(text.length / size));
  return Array.from({ length: n }, (_, i) => `${PREFIX}:${id}:${i + 1}/${n}:${text.slice(i * size, (i + 1) * size)}`);
}

export const isQrPart = (s: string) => s.startsWith(`${PREFIX}:`);

/** Joins parts in any order. Throws on a missing part, a mixed set, or a checksum mismatch. */
export function joinQrParts(parts: string[]): string {
  const seen = new Map<number, string>();
  let id: string | undefined;
  let total: number | undefined;
  for (const raw of parts.map((p) => p.trim()).filter(Boolean)) {
    const m = /^LB1:([0-9a-f]{8}):(\d+)\/(\d+):(.*)$/s.exec(raw);
    if (!m) throw new Error("not a Lifeboat QR part");
    const [, pid, si, sn, chunk] = m;
    const i = Number(si);
    const n = Number(sn);
    if (id !== undefined && (pid !== id || n !== total)) throw new Error("parts come from different responses");
    if (i < 1 || i > n) throw new Error(`bad part number ${i}/${n}`);
    id = pid;
    total = n;
    seen.set(i, chunk!);
  }
  if (id === undefined || total === undefined) throw new Error("no parts");
  const missing = Array.from({ length: total }, (_, k) => k + 1).filter((k) => !seen.has(k));
  if (missing.length) throw new Error(`missing part(s) ${missing.join(", ")} of ${total}`);
  const text = Array.from({ length: total }, (_, k) => seen.get(k + 1)!).join("");
  if (idOf(text) !== id) throw new Error("checksum mismatch: a part was damaged");
  return text;
}
