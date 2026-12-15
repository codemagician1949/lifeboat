/**
 * Real WebAuthn passkeys (secp256r1) that sign Lifeboat auth entries.
 * The contract (OpenZeppelin's WebAuthn verifier) checks: type webauthn.get,
 * challenge = base64url(digest), user present + user verified flags, and a
 * low-S P-256 signature over authenticatorData || sha256(clientDataJSON).
 */
import { p256 } from "@noble/curves/nist.js";
import type { PasskeySigner } from "@lifeboat/sdk";
import type { scval } from "@lifeboat/sdk";
import { SoftPasskey } from "@lifeboat/sdk";

export type StoredPasskey =
  | { kind: "webauthn"; credentialId: string; publicKey: string } // base64url id, hex key
  | { kind: "soft"; secret: string }; // demo fallback where passkeys are unavailable

const b64u = {
  enc: (b: ArrayBuffer | Uint8Array) => btoa(String.fromCharCode(...new Uint8Array(b as ArrayBuffer))).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, ""),
  dec: (s: string) => Uint8Array.from(atob(s.replace(/-/g, "+").replace(/_/g, "/") + "===".slice((s.length + 3) % 4)), (c) => c.charCodeAt(0)),
};
export const hex = (b: Uint8Array) => Array.from(b, (x) => x.toString(16).padStart(2, "0")).join("");
export const unhex = (h: string) => Uint8Array.from(h.match(/../g) ?? [], (x) => parseInt(x, 16));

export function passkeysAvailable(): boolean {
  return typeof window !== "undefined" && !!window.PublicKeyCredential && window.isSecureContext;
}

/** Creates a platform passkey and returns its uncompressed P-256 public key. */
export async function createPasskey(label: string): Promise<StoredPasskey> {
  const cred = (await navigator.credentials.create({
    publicKey: {
      challenge: crypto.getRandomValues(new Uint8Array(32)),
      rp: { name: "Lifeboat", id: location.hostname },
      user: { id: crypto.getRandomValues(new Uint8Array(16)), name: label, displayName: label },
      pubKeyCredParams: [{ type: "public-key", alg: -7 }],
      authenticatorSelection: { residentKey: "preferred", userVerification: "required" },
      timeout: 120_000,
      attestation: "none",
    },
  })) as PublicKeyCredential | null;
  if (!cred) throw new Error("Passkey creation was cancelled");
  const resp = cred.response as AuthenticatorAttestationResponse;
  const spki = resp.getPublicKey?.();
  if (!spki) throw new Error("This browser cannot export the passkey's public key");
  const raw = new Uint8Array(spki).slice(-65); // SPKI for P-256 ends with 04 || X || Y
  if (raw[0] !== 4) throw new Error("Unexpected passkey key format");
  return { kind: "webauthn", credentialId: b64u.enc(cred.rawId), publicKey: hex(raw) };
}

const N = p256.Point.CURVE().n;

class BrowserPasskey implements PasskeySigner {
  readonly publicKey: Uint8Array;
  constructor(private readonly s: Extract<StoredPasskey, { kind: "webauthn" }>) {
    this.publicKey = unhex(s.publicKey);
  }
  async sign(digest: Uint8Array): Promise<scval.WebAuthnSigData> {
    const cred = (await navigator.credentials.get({
      publicKey: {
        challenge: digest as BufferSource,
        allowCredentials: [{ type: "public-key", id: b64u.dec(this.s.credentialId) as BufferSource }],
        userVerification: "required",
        rpId: location.hostname,
        timeout: 120_000,
      },
    })) as PublicKeyCredential | null;
    if (!cred) throw new Error("Passkey signing was cancelled");
    const r = cred.response as AuthenticatorAssertionResponse;
    let sig = p256.Signature.fromBytes(new Uint8Array(r.signature), "der");
    if (sig.s > N / 2n) sig = new p256.Signature(sig.r, N - sig.s); // the host requires low-S
    return {
      authenticatorData: new Uint8Array(r.authenticatorData),
      clientData: new Uint8Array(r.clientDataJSON),
      signature: sig.toBytes("compact"),
    };
  }
}

export function passkeySigner(s: StoredPasskey): PasskeySigner {
  return s.kind === "webauthn" ? new BrowserPasskey(s) : new SoftPasskey(unhex(s.secret), location.origin);
}
