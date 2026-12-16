/**
 * "Protected mode for any Stellar wallet": the two calls a wallet needs.
 *
 *   const lb = await protect({ ... });          // once: deploy a Lifeboat owned by the wallet's key
 *   const r  = await protectedSend(lb, ...);   // every send: instant if within the cap, else queued
 *
 * The wallet keeps its own key and UI. The policy lives in the contract, so a
 * wallet can't weaken it by mistake: `protectedSend` only decides which of the
 * two allowed doors to knock on, and the contract checks again.
 */
import type { Keypair } from "@stellar/stellar-sdk";
import { LifeboatClient, contractErrorName, type OwnerKeyHandle } from "./account.ts";
import type { Chain, Source } from "./chain.ts";
import { deployDigest, Ed25519Key } from "./crypto.ts";
import * as sv from "./scval.ts";
import { DEFAULT_LIMITS } from "./scval.ts";

export interface ProtectOptions {
  chain: Chain;
  /** Pays fees (a relayer in production); never holds the wallet's key. */
  submitter: Source;
  factory: string;
  priceGuard: string;
  /** The wallet's existing key: it becomes the Lifeboat's owner. */
  owner: Keypair;
  /** sha256 of each guardian's ML-DSA-65 public key (GuardianKey.keyHash). */
  guardians: Uint8Array[];
  /** Where a rescue can send funds. Fixed at setup; changing it takes 48h. */
  vault: string;
  limits?: Partial<sv.Limits>;
}

export interface Protected {
  client: LifeboatClient;
  owner: OwnerKeyHandle;
  /** The config the owner signed; check it against `client.config()` before funding. */
  config: sv.Config;
  deployHash: string;
}

export const ownerFromKeypair = (kp: Keypair): OwnerKeyHandle => ({ index: 0, ed25519: new Ed25519Key(kp.rawSecretKey()) });

/** Deploys a Lifeboat through the factory, owned by the wallet's Ed25519 key. */
export async function protect(o: ProtectOptions): Promise<Protected> {
  const key = new Ed25519Key(o.owner.rawSecretKey());
  const owner: OwnerKeyHandle = { index: 0, ed25519: key };
  const config: sv.Config = {
    owners: [{ ed25519: key.publicKey }],
    guardians: o.guardians,
    freezeKey: null,
    vault: o.vault,
    heir: null,
    priceGuard: o.priceGuard,
    limits: { ...DEFAULT_LIMITS, ...o.limits },
  };
  const proof = sv.ownerProof({ ed25519: key.sign(deployDigest(o.chain.passphrase, o.factory, config)) });
  const r = await o.chain.invoke(o.submitter, o.factory, "deploy", [sv.config(config), proof]);
  return { client: new LifeboatClient(o.chain, r.returnValue as string, o.submitter), owner, config, deployHash: r.hash };
}

export type SendResult =
  | { mode: "instant"; hash: string }
  | { mode: "queued"; hash: string; id: bigint; reason: string };

/**
 * Sends instantly when the contract would allow it (within the rolling 24h USD
 * cap and not frozen); otherwise queues it behind the tiered delay, where a
 * guardian can veto. A frozen account fails here too, as it should.
 */
export async function protectedSend(p: Protected, asset: string, to: string, amount: bigint): Promise<SendResult> {
  const sim = await p.client.simulateTransfer(p.owner, asset, to, amount);
  if (sim.instant) {
    const r = await p.client.transfer(p.owner, asset, to, amount);
    return { mode: "instant", hash: r.hash };
  }
  try {
    const q = await p.client.queue(p.owner, asset, to, amount);
    return { mode: "queued", hash: q.hash, id: BigInt(q.returnValue as bigint), reason: sim.reason ?? "over the instant cap" };
  } catch (e) {
    throw new Error(`Lifeboat refused the transfer: ${contractErrorName(e) ?? (e as Error).message}`);
  }
}
