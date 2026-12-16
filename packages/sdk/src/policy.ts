/**
 * Predicts what the account's policy will do with a transfer: instant, or
 * queued with which delay, and how many guardians can release it early.
 * Mirrors lifeboat-common::policy (delay_for, guardians_for_early_release).
 * The contract is the judge; this is for display and for "will it wait?".
 */
export interface RawLimits {
  instant_cap: bigint | number | string;
  contact_cap: bigint | number | string;
  tier1_max: bigint | number | string;
  tier2_max: bigint | number | string;
  delay1: bigint | number | string;
  delay2: bigint | number | string;
  delay3: bigint | number | string;
  two_guardian_above: bigint | number | string;
}

export interface Prediction {
  outcome: "instant" | "queued" | "blocked";
  /** Seconds a queued transfer waits. */
  delaySeconds?: number;
  /** Guardians needed to release it early (0 = impossible with the current guardian count). */
  guardiansForEarlyRelease?: number;
  reason: string;
}

const B = (x: bigint | number | string) => BigInt(x);
const usd = (v: bigint) => `$${(Number(v) / 1e7).toFixed(2)}`;

/**
 * `amountUsd`: USD value with 7 decimals, or null if unpriced (counts as +infinity).
 * `instantLeft` / `contactLeft`: allowance left in the rolling 24h windows, 7 decimals.
 */
export function predictTransfer(p: {
  limits: RawLimits;
  amountUsd: bigint | null;
  instantLeft: bigint;
  contactLeft: bigint;
  activeContact: boolean;
  frozen: boolean;
  guardianCount: number;
}): Prediction {
  if (p.frozen) return { outcome: "blocked", reason: "The account is frozen: nothing can leave except a rescue to the owner's vault." };
  const L = p.limits;
  const left = p.activeContact ? p.contactLeft : p.instantLeft;
  if (p.amountUsd != null && p.amountUsd <= left) {
    return { outcome: "instant", reason: `Within the ${p.activeContact ? "trusted-contact" : "instant"} allowance left today (${usd(left)}).` };
  }
  const delay =
    p.amountUsd == null ? B(L.delay3) : p.amountUsd <= B(L.tier1_max) ? B(L.delay1) : p.amountUsd <= B(L.tier2_max) ? B(L.delay2) : B(L.delay3);
  const need = p.amountUsd != null && p.amountUsd <= B(L.two_guardian_above) ? 1 : 2;
  return {
    outcome: "queued",
    delaySeconds: Number(delay),
    guardiansForEarlyRelease: need <= p.guardianCount ? need : 0,
    reason:
      p.amountUsd == null
        ? "The token has no trusted price, so it counts as unlimited and waits the longest tier."
        : `${usd(p.amountUsd)} is over the ${usd(left)} left today, so it waits ${Number(delay) / 3600}h and any guardian can veto it.`,
  };
}

// ---- exchange deposit addresses (CAP-84 muxed contract addresses) -----------------------

import { StrKey } from "@stellar/stellar-sdk";

/**
 * A `W…` deposit address for a Lifeboat: the same contract plus a 64-bit id
 * (CAP-84). Money sent to it lands in the Lifeboat; the transfer event carries
 * `to_muxed_id`, so deposits can be told apart (one id per exchange).
 */
export function depositAddress(lifeboat: string, id: bigint): string {
  if (id < 0n || id >= 1n << 64n) throw new Error("id must fit in 64 bits");
  const b = new Uint8Array(40);
  b.set(StrKey.decodeContract(lifeboat), 0);
  new DataView(b.buffer).setBigUint64(32, id);
  return StrKey.encodeMuxedContract(Buffer.from(b));
}

export function parseDepositAddress(w: string): { lifeboat: string; id: bigint } {
  const b = new Uint8Array(StrKey.decodeMuxedContract(w));
  return { lifeboat: StrKey.encodeContract(Buffer.from(b.slice(0, 32))), id: new DataView(b.buffer, b.byteOffset).getBigUint64(32) };
}
