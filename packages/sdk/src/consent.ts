/**
 * Signed owner consent for off-chain preferences (e.g. keeper auto-execute).
 *
 * The owner's device signs `lifeboat-consent-v1|<account>|<action>|<unix ms>`
 * with the account's freeze-only key; the server checks the signature
 * against the account's on-chain `freeze_key`, that the time is within
 * 5 minutes, and that it is newer than the last consent it accepted for
 * that account (no replay). The key itself never leaves the device.
 */
import { ed25519 } from "@noble/curves/ed25519.js";
import type { Ed25519Key } from "./crypto.ts";

export const CONSENT_MAX_SKEW_MS = 5 * 60_000;

export const consentMessage = (account: string, action: string, at: number) =>
  new TextEncoder().encode(`lifeboat-consent-v1|${account}|${action}|${at}`);

export interface Consent {
  account: string;
  action: string;
  at: number;
  /** hex Ed25519 signature */
  sig: string;
}

const hex = (b: Uint8Array) => Array.from(b, (x) => x.toString(16).padStart(2, "0")).join("");
const unhex = (s: string) => new Uint8Array((s.match(/../g) ?? []).map((x) => parseInt(x, 16)));

export function signConsent(key: Ed25519Key, account: string, action: string, at = Date.now()): Consent {
  return { account, action, at, sig: hex(key.sign(consentMessage(account, action, at))) };
}

/** Checks a consent against the expected key. Returns why it fails, or null. */
export function checkConsent(c: Consent, action: string, freezeKey: Uint8Array | null | undefined, now = Date.now(), lastAt = 0): string | null {
  if (!freezeKey) return "this account has no freeze-only key to sign with";
  if (c.action !== action) return "wrong action";
  if (typeof c.at !== "number" || Math.abs(now - c.at) > CONSENT_MAX_SKEW_MS) return "consent is too old or from the future";
  if (c.at <= lastAt) return "consent already used";
  if (typeof c.sig !== "string" || !/^[0-9a-f]{128}$/i.test(c.sig)) return "bad signature";
  try {
    return ed25519.verify(unhex(c.sig), consentMessage(c.account, action, c.at), freezeKey) ? null : "signature doesn't match this account's freeze-only key";
  } catch {
    return "bad signature";
  }
}
