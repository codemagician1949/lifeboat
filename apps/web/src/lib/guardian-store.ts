/**
 * The guardian's ML-DSA-65 key on the guardian's own device.
 *
 * The 32-byte seed is made in the browser and never sent anywhere. At rest it
 * is encrypted with AES-256-GCM under a key from either:
 *  - the WebAuthn PRF extension of a passkey made for this purpose (Face ID /
 *    fingerprint unlocks it; supported by recent Chrome, Safari 18+, Android), or
 *  - a passphrase (PBKDF2-SHA256, 600k iterations) where PRF is missing.
 * An encrypted backup file can always be exported.
 */
import { GuardianKey } from "@lifeboat/sdk";
import { hex, unhex } from "./passkey";

const KEY = "lifeboat.guardian.v1";

export interface GuardianVault {
  v: 1;
  kind: "prf" | "passphrase";
  credentialId?: string; // base64url (prf)
  prfSalt?: string; // hex (prf)
  kdfSalt?: string; // hex (passphrase)
  iv: string; // hex
  ct: string; // hex, AES-GCM(seed)
  keyHash: string; // hex, public: sha256(ML-DSA public key)
  accounts: string[]; // Lifeboats this key guards
  createdAt: string;
}

const b64u = {
  enc: (b: ArrayBuffer | Uint8Array) => btoa(String.fromCharCode(...new Uint8Array(b as ArrayBuffer))).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, ""),
  dec: (s: string) => Uint8Array.from(atob(s.replace(/-/g, "+").replace(/_/g, "/") + "===".slice((s.length + 3) % 4)), (c) => c.charCodeAt(0)),
};
const rand = (n: number) => crypto.getRandomValues(new Uint8Array(n));
const buf = (b: Uint8Array) => b as unknown as BufferSource;

export const loadGuardian = (): GuardianVault | null => {
  try {
    return JSON.parse(localStorage.getItem(KEY) ?? "null");
  } catch {
    return null;
  }
};
export const saveGuardian = (v: GuardianVault) => localStorage.setItem(KEY, JSON.stringify(v));
export const forgetGuardian = () => localStorage.removeItem(KEY);

async function aesKey(raw: Uint8Array) {
  return crypto.subtle.importKey("raw", buf(raw), "AES-GCM", false, ["encrypt", "decrypt"]);
}
async function passphraseKey(pass: string, salt: Uint8Array) {
  const base = await crypto.subtle.importKey("raw", new TextEncoder().encode(pass), "PBKDF2", false, ["deriveKey"]);
  return crypto.subtle.deriveKey({ name: "PBKDF2", hash: "SHA-256", salt: buf(salt), iterations: 600_000 }, base, { name: "AES-GCM", length: 256 }, false, ["encrypt", "decrypt"]);
}

/** Does this browser support the PRF extension? (A real answer needs a create() call; this is the cheap check.) */
export async function prfLikely(): Promise<boolean> {
  const P = window.PublicKeyCredential as unknown as { getClientCapabilities?: () => Promise<Record<string, boolean>> } | undefined;
  if (!P || !window.isSecureContext) return false;
  try {
    const caps = await P.getClientCapabilities?.();
    if (caps && "extension:prf" in caps) return Boolean(caps["extension:prf"]);
  } catch {
    /* fall through */
  }
  return true; // unknown: try it, fall back to a passphrase if the result has no PRF output
}

async function prfCreate(label: string, salt: Uint8Array): Promise<{ credentialId: string; secret?: Uint8Array }> {
  const cred = (await navigator.credentials.create({
    publicKey: {
      challenge: rand(32),
      rp: { name: "Lifeboat guardian", id: location.hostname },
      user: { id: rand(16), name: label, displayName: label },
      pubKeyCredParams: [{ type: "public-key", alg: -7 }, { type: "public-key", alg: -257 }],
      authenticatorSelection: { residentKey: "preferred", userVerification: "required" },
      extensions: { prf: { eval: { first: buf(salt) } } } as AuthenticationExtensionsClientInputs,
      timeout: 120_000,
    },
  })) as PublicKeyCredential | null;
  if (!cred) throw new Error("cancelled");
  const ext = cred.getClientExtensionResults() as { prf?: { enabled?: boolean; results?: { first?: ArrayBuffer } } };
  const id = b64u.enc(cred.rawId);
  if (ext.prf?.results?.first) return { credentialId: id, secret: new Uint8Array(ext.prf.results.first) };
  if (!ext.prf?.enabled) throw new Error("no-prf");
  return { credentialId: id, secret: await prfGet(id, salt) }; // some authenticators only evaluate PRF on get()
}

async function prfGet(credentialId: string, salt: Uint8Array): Promise<Uint8Array> {
  const cred = (await navigator.credentials.get({
    publicKey: {
      challenge: rand(32),
      allowCredentials: [{ type: "public-key", id: buf(b64u.dec(credentialId)) }],
      userVerification: "required",
      rpId: location.hostname,
      extensions: { prf: { eval: { first: buf(salt) } } } as AuthenticationExtensionsClientInputs,
      timeout: 120_000,
    },
  })) as PublicKeyCredential | null;
  if (!cred) throw new Error("cancelled");
  const first = (cred.getClientExtensionResults() as { prf?: { results?: { first?: ArrayBuffer } } }).prf?.results?.first;
  if (!first) throw new Error("no-prf");
  return new Uint8Array(first);
}

/** Makes a new guardian key and stores it encrypted. Uses PRF when possible, else the passphrase. */
export async function createGuardian(opts: { account: string; passphrase?: string; preferPrf: boolean }): Promise<{ vault: GuardianVault; key: GuardianKey }> {
  const seed = rand(32);
  const key = new GuardianKey(seed);
  const iv = rand(12);
  let vault: Omit<GuardianVault, "ct" | "iv"> | null = null;
  let k: CryptoKey | null = null;
  if (opts.preferPrf) {
    try {
      const salt = rand(32);
      const r = await prfCreate(`Guardian for ${opts.account.slice(0, 6)}`, salt);
      k = await aesKey(r.secret!);
      vault = { v: 1, kind: "prf", credentialId: r.credentialId, prfSalt: hex(salt), keyHash: hex(key.keyHash), accounts: [opts.account], createdAt: new Date().toISOString() };
    } catch (e) {
      if ((e as Error).message !== "no-prf" || !opts.passphrase) throw e;
    }
  }
  if (!vault) {
    if (!opts.passphrase || opts.passphrase.length < 8) throw new Error("Choose a passphrase of at least 8 characters.");
    const salt = rand(16);
    k = await passphraseKey(opts.passphrase, salt);
    vault = { v: 1, kind: "passphrase", kdfSalt: hex(salt), keyHash: hex(key.keyHash), accounts: [opts.account], createdAt: new Date().toISOString() };
  }
  const ct = new Uint8Array(await crypto.subtle.encrypt({ name: "AES-GCM", iv: buf(iv) }, k!, buf(seed)));
  seed.fill(0);
  const full: GuardianVault = { ...vault, iv: hex(iv), ct: hex(ct) };
  saveGuardian(full);
  return { vault: full, key };
}

/** Unlocks the key (Face ID / fingerprint via PRF, or the passphrase). */
export async function unlockGuardian(v: GuardianVault, passphrase?: string): Promise<GuardianKey> {
  const k =
    v.kind === "prf"
      ? await aesKey(await prfGet(v.credentialId!, unhex(v.prfSalt!)))
      : await passphraseKey(passphrase ?? "", unhex(v.kdfSalt!));
  let seed: Uint8Array;
  try {
    seed = new Uint8Array(await crypto.subtle.decrypt({ name: "AES-GCM", iv: buf(unhex(v.iv)) }, k, buf(unhex(v.ct))));
  } catch {
    throw new Error(v.kind === "prf" ? "That passkey can't unlock this key." : "Wrong passphrase.");
  }
  const key = new GuardianKey(seed);
  seed.fill(0);
  if (hex(key.keyHash) !== v.keyHash) throw new Error("Key check failed.");
  return key;
}

/** The encrypted backup file (safe to store in a cloud drive: it needs the passkey or passphrase). */
export function backupFile(v: GuardianVault): Blob {
  return new Blob([JSON.stringify({ lifeboatGuardianBackup: 1, ...v }, null, 2)], { type: "application/json" });
}

export async function restoreBackup(file: File): Promise<GuardianVault> {
  const j = JSON.parse(await file.text()) as GuardianVault & { lifeboatGuardianBackup?: number };
  if (j.lifeboatGuardianBackup !== 1 || !j.ct || !j.iv || !j.keyHash) throw new Error("Not a Lifeboat guardian backup.");
  delete j.lifeboatGuardianBackup;
  saveGuardian(j);
  return j;
}
