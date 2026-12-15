/**
 * The Lifeboat vault: where rescues land. Spending from it needs two keys,
 * the offline ML-DSA recovery key plus the owner's passkey.
 */
import { sha256 } from "@noble/hashes/sha2.js";
import { Keypair } from "@stellar/stellar-sdk";
import type { Chain } from "./chain.ts";
import { vaultDigest, type GuardianKey, type SoftPasskey } from "./crypto.ts";
import * as sv from "./scval.ts";

const SIG_TTL_LEDGERS = 500;

export class VaultClient {
  constructor(readonly chain: Chain, readonly id: string, readonly submitter: Keypair) {}

  private read<T>(fn: string, args: Parameters<Chain["read"]>[3] = []) {
    return this.chain.read(this.submitter.publicKey(), this.id, fn, args) as Promise<T>;
  }
  config = () => this.read<Record<string, unknown>>("config");
  claim = () => this.read<unknown>("claim");
  async nextNonce(who: Uint8Array) {
    return BigInt(await this.read<bigint>("nonce", [sv.bytes(who)])) + 1n;
  }

  /** Owner-key nonces are keyed by sha256(XDR(owner key)). */
  static ownerNonceKey(owner: sv.OwnerKey): Uint8Array {
    return sha256(new Uint8Array(sv.ownerKey(owner).toXDR()));
  }

  /** Withdraw `amount` of `asset` to `to`: recovery key + owner passkey. */
  async withdraw(recovery: GuardianKey, owner: SoftPasskey, asset: string, to: string, amount: bigint) {
    const action: sv.VaultAction = { type: "Withdraw", asset, to, amount };
    const expiry = (await this.chain.latestLedger()) + SIG_TTL_LEDGERS;
    const rNonce = await this.nextNonce(recovery.keyHash);
    const oNonce = await this.nextNonce(VaultClient.ownerNonceKey({ passkey: owner.publicKey }));
    const rSig: sv.GuardianSig = {
      publicKey: recovery.publicKey,
      signature: recovery.signDigest(vaultDigest(this.chain.passphrase, this.id, action, rNonce, expiry)),
      nonce: rNonce,
      expiryLedger: expiry,
    };
    const oProof = owner.sign(vaultDigest(this.chain.passphrase, this.id, action, oNonce, expiry));
    return this.chain.invoke(this.submitter, this.id, "withdraw", [
      sv.addr(asset),
      sv.addr(to),
      sv.i128(amount),
      sv.guardianSig(rSig),
      sv.variant("Owner", sv.ownerApproval({ passkey: oProof }, oNonce, expiry)),
    ]);
  }
}
