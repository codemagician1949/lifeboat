/**
 * Owner recovery after every device is lost (CLAUDE.md §5.1 `propose_recovery`).
 *
 * The owner, on a new phone, makes a new passkey and shows a recovery code.
 * A guardian signs `ProposeRecovery(new owner keys)` with ML-DSA-65. The
 * change waits 7 days; only the owner (from any old device still in hand)
 * can cancel it, and a guardian can't veto it. After the wait anyone can
 * `apply` it, even while the account is frozen. The guardian never chooses
 * the keys: they come from the owner's own new device.
 *
 * Code format (fits one QR): `lifeboat-recover:<C…account>:<key>[,<key>]`
 * where each key is `p<65-byte P-256 public key hex>` or `e<32-byte ed25519 hex>`.
 */
import { StrKey } from "@stellar/stellar-sdk";
import type { OwnerKey } from "./scval.ts";

export interface RecoveryRequest {
  account: string;
  owners: OwnerKey[];
}

const hex = (b: Uint8Array) => Array.from(b, (x) => x.toString(16).padStart(2, "0")).join("");
const unhex = (s: string) => new Uint8Array(s.match(/../g)!.map((x) => parseInt(x, 16)));

export const ownerKeyText = (k: OwnerKey) => ("passkey" in k ? `p${hex(k.passkey)}` : `e${hex(k.ed25519)}`);

export function parseOwnerKeyText(s: string): OwnerKey {
  if (/^p04[0-9a-f]{128}$/i.test(s)) return { passkey: unhex(s.slice(1).toLowerCase()) };
  if (/^e[0-9a-f]{64}$/i.test(s)) return { ed25519: unhex(s.slice(1).toLowerCase()) };
  throw new Error("not an owner key: expected p<65-byte P-256 key> or e<32-byte ed25519 key>");
}

export const recoveryCode = (r: RecoveryRequest) => `lifeboat-recover:${r.account}:${r.owners.map(ownerKeyText).join(",")}`;

export function parseRecoveryCode(code: string): RecoveryRequest {
  const m = code.trim().match(/^lifeboat-recover:(C[A-Z2-7]{55}):([^:]+)$/);
  if (!m || !StrKey.isValidContract(m[1]!)) throw new Error("not a Lifeboat recovery code");
  const owners = m[2]!.split(",").map(parseOwnerKeyText);
  if (owners.length < 1 || owners.length > 3) throw new Error("a recovery names 1 to 3 owner keys");
  return { account: m[1]!, owners };
}

/** True if `k` is one of `owners` (as `config().owners` decodes them: `["Passkey", Buffer]`). */
export function ownerListIncludes(owners: unknown[], k: OwnerKey): boolean {
  const want = ownerKeyText(k);
  return owners.some((o) => {
    if (!Array.isArray(o) || o.length < 2) return false;
    const [tag, bytes] = o as [string, Uint8Array];
    return (tag === "Passkey" ? "p" : tag === "Ed25519" ? "e" : "?") + hex(new Uint8Array(bytes)) === want;
  });
}
