/**
 * Digests and signers. The digests are byte-for-byte the same as the
 * contract's (`guardian::action_digest`, `auth::owner_digest`); shared test
 * vectors and a live testnet check (`scripts/gate.ts`) prove it.
 */
import { ml_dsa65 } from "@noble/post-quantum/ml-dsa.js";
import { p256 } from "@noble/curves/nist.js";
import { ed25519 } from "@noble/curves/ed25519.js";
import { sha256 } from "@noble/hashes/sha2.js";
import { Address, hash } from "@stellar/stellar-sdk";
import * as sv from "./scval.ts";

export const DOMAIN = new TextEncoder().encode("LIFEBOAT-v1");
/** Shared Starseal / Perch / nido ML-DSA context string. */
export const ML_DSA_CONTEXT = new TextEncoder().encode("nido-mldsa-v1");

const concat = (...parts: Uint8Array[]) => {
  const out = new Uint8Array(parts.reduce((n, p) => n + p.length, 0));
  let o = 0;
  for (const p of parts) {
    out.set(p, o);
    o += p.length;
  }
  return out;
};

const be64 = (n: bigint) => {
  const b = new Uint8Array(8);
  new DataView(b.buffer).setBigUint64(0, n);
  return b;
};
const be32 = (n: number) => {
  const b = new Uint8Array(4);
  new DataView(b.buffer).setUint32(0, n);
  return b;
};

export const networkId = (passphrase: string) => new Uint8Array(hash(Buffer.from(passphrase)));

/**
 * sha256("LIFEBOAT-v1" || network_id || XDR(contract) || XDR(action) || nonce_be64 || expiry_be32)
 */
export function actionDigest(
  passphrase: string,
  contract: string,
  action: sv.GuardianAction,
  nonce: bigint,
  expiryLedger: number,
): Uint8Array {
  return sha256(
    concat(
      DOMAIN,
      networkId(passphrase),
      new Uint8Array(new Address(contract).toScVal().toXDR()),
      new Uint8Array(sv.guardianAction(action).toXDR()),
      be64(nonce),
      be32(expiryLedger),
    ),
  );
}

export const RADAR_DOMAIN = new TextEncoder().encode("LIFEBOAT-RADAR-v1");

/** Scam-radar report digest: sha256("LIFEBOAT-RADAR-v1" || network_id || XDR(radar) || XDR(account) || transfer_id_be64 || expiry_be32). */
export function radarDigest(passphrase: string, radar: string, account: string, transferId: bigint, expiryLedger: number): Uint8Array {
  return sha256(
    concat(
      RADAR_DOMAIN,
      networkId(passphrase),
      new Uint8Array(new Address(radar).toScVal().toXDR()),
      new Uint8Array(new Address(account).toScVal().toXDR()),
      be64(transferId),
      be32(expiryLedger),
    ),
  );
}

export const RADAR_JOIN_DOMAIN = new TextEncoder().encode("LIFEBOAT-RADAR-JOIN-v1");

/** Joining the anonymous radar group: sha256("LIFEBOAT-RADAR-JOIN-v1" || network_id || XDR(radar) || XDR(account) || commitment(32) || expiry_be32). */
export function radarJoinDigest(passphrase: string, radar: string, account: string, commitment: Uint8Array, expiryLedger: number): Uint8Array {
  if (commitment.length !== 32) throw new Error("commitment must be 32 bytes");
  return sha256(
    concat(
      RADAR_JOIN_DOMAIN,
      networkId(passphrase),
      new Uint8Array(new Address(radar).toScVal().toXDR()),
      new Uint8Array(new Address(account).toScVal().toXDR()),
      commitment,
      be32(expiryLedger),
    ),
  );
}

export const VAULT_DOMAIN = new TextEncoder().encode("LIFEBOAT-VAULT-v1");
export const DEPLOY_DOMAIN = new TextEncoder().encode("LIFEBOAT-DEPLOY-v1");

/** Vault digest: same layout as the account's, with the vault domain. */
export function vaultDigest(passphrase: string, vault: string, action: sv.VaultAction, nonce: bigint, expiryLedger: number): Uint8Array {
  return sha256(
    concat(
      VAULT_DOMAIN,
      networkId(passphrase),
      new Uint8Array(new Address(vault).toScVal().toXDR()),
      new Uint8Array(sv.vaultAction(action).toXDR()),
      be64(nonce),
      be32(expiryLedger),
    ),
  );
}

/** Factory deploy digest: sha256("LIFEBOAT-DEPLOY-v1" || network_id || XDR(factory) || sha256(XDR(config))). */
export function deployDigest(passphrase: string, factory: string, config: sv.Config): Uint8Array {
  return sha256(
    concat(
      DEPLOY_DOMAIN,
      networkId(passphrase),
      new Uint8Array(new Address(factory).toScVal().toXDR()),
      sha256(new Uint8Array(sv.config(config).toXDR())),
    ),
  );
}

/** sha256(XDR(OwnerAuthPreimage { account, signature_payload })) */
export function ownerDigest(account: string, signaturePayload: Uint8Array): Uint8Array {
  const pre = sv.struct({ account: sv.addr(account), signature_payload: sv.bytes(signaturePayload) });
  return sha256(new Uint8Array(pre.toXDR()));
}

// ---- signers ------------------------------------------------------------------

/** An ML-DSA-65 guardian key, derived from a 32-byte seed. */
export class GuardianKey {
  readonly publicKey: Uint8Array;
  private readonly secretKey: Uint8Array;

  constructor(seed: Uint8Array) {
    if (seed.length !== 32) throw new Error("seed must be 32 bytes");
    const k = ml_dsa65.keygen(seed);
    this.publicKey = k.publicKey;
    this.secretKey = k.secretKey;
  }

  /** sha256(public key): the guardian's on-chain identity. */
  get keyHash(): Uint8Array {
    return sha256(this.publicKey);
  }

  signDigest(digest: Uint8Array): Uint8Array {
    return ml_dsa65.sign(digest, this.secretKey, { context: ML_DSA_CONTEXT, extraEntropy: false });
  }

  /** Signs `action` for `contract` and returns the contract argument. */
  sign(passphrase: string, contract: string, action: sv.GuardianAction, nonce: bigint, expiryLedger: number): sv.GuardianSig {
    const digest = actionDigest(passphrase, contract, action, nonce, expiryLedger);
    return { publicKey: this.publicKey, signature: this.signDigest(digest), nonce, expiryLedger };
  }
}

export class Ed25519Key {
  readonly publicKey: Uint8Array;
  constructor(private readonly seed: Uint8Array) {
    this.publicKey = ed25519.getPublicKey(seed);
  }
  sign(msg: Uint8Array): Uint8Array {
    return ed25519.sign(msg, this.seed);
  }
}

const b64url = (b: Uint8Array) => Buffer.from(b).toString("base64url");

/**
 * A software passkey for scripts and tests. It produces exactly what
 * `navigator.credentials.get({ publicKey: { challenge: digest } })` returns,
 * so the on-chain WebAuthn verifier treats it like a real one.
 */
export class SoftPasskey {
  readonly publicKey: Uint8Array; // 65 bytes, uncompressed
  constructor(private readonly secret: Uint8Array, private readonly origin = "https://lifeboat.test") {
    this.publicKey = p256.getPublicKey(secret, false);
  }
  sign(digest: Uint8Array): sv.WebAuthnSigData {
    const authenticatorData = concat(sha256(new TextEncoder().encode("lifeboat.test")), new Uint8Array([0x05, 0, 0, 0, 1]));
    const clientData = new TextEncoder().encode(
      JSON.stringify({ type: "webauthn.get", challenge: b64url(digest), origin: this.origin, crossOrigin: false }),
    );
    const msg = concat(authenticatorData, sha256(clientData));
    // noble signs sha256(msg) with low-S by default (prehash).
    const signature = p256.sign(msg, this.secret, { lowS: true, prehash: true, format: "compact" });
    return { signature, authenticatorData, clientData };
  }
}
