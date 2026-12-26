/**
 * The Lifeboat vault: where rescues land. Spending from it needs two keys:
 * the offline ML-DSA recovery key plus the owner's passkey, or (if set up
 * with `recoveryWithGuardian`) the recovery key plus one guardian.
 */
import { sha256 } from "@noble/hashes/sha2.js";
import type { Chain, Source } from "./chain.ts";
import { vaultDigest, type GuardianKey } from "./crypto.ts";
import type { PasskeySigner } from "./account.ts";
import * as sv from "./scval.ts";

const SIG_TTL_LEDGERS = 500;

export class VaultClient {
  constructor(readonly chain: Chain, readonly id: string, readonly submitter: Source) {}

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

  /** When the owner was last active: the later of the vault's own clock and its linked account's. */
  lastActivity = () => this.read<bigint>("last_activity");
  /** The vault's own clock alone (owner-signed vault actions). */
  ownActivity = () => this.read<bigint>("own_activity");
  /** The Lifeboat account whose activity also counts as the owner's, if linked. */
  linkedAccount = () => this.read<string | null>("account");

  private async ownerOk(owner: PasskeySigner, action: sv.VaultAction, expiry: number) {
    const n = await this.nextNonce(VaultClient.ownerNonceKey({ passkey: owner.publicKey }));
    const proof = await owner.sign(vaultDigest(this.chain.passphrase, this.id, action, n, expiry));
    return sv.ownerApproval({ passkey: proof }, n, expiry);
  }
  private async mldsa(k: GuardianKey, action: sv.VaultAction, expiry: number): Promise<sv.GuardianSig> {
    const nonce = await this.nextNonce(k.keyHash);
    return { publicKey: k.publicKey, signature: k.signDigest(vaultDigest(this.chain.passphrase, this.id, action, nonce, expiry)), nonce, expiryLedger: expiry };
  }
  private expiry = async () => (await this.chain.latestLedger()) + SIG_TTL_LEDGERS;

  /** Commit (or clear) the heir: recovery key + owner passkey. */
  async setHeir(recovery: GuardianKey, owner: PasskeySigner, heir: string | null) {
    const a: sv.VaultAction = { type: "SetHeir", heir };
    const x = await this.expiry();
    return this.chain.invoke(this.submitter, this.id, "set_heir", [sv.opt(heir, sv.addr), sv.guardianSig(await this.mldsa(recovery, a, x)), await this.ownerOk(owner, a, x)]);
  }
  /**
   * Owner: count `account`'s activity as the owner's (null unlinks), so
   * everyday use of the account keeps the vault's inheritance clock fresh.
   * The account must name this vault as its rescue vault.
   */
  async linkAccount(owner: PasskeySigner, account: string | null) {
    return this.chain.invoke(this.submitter, this.id, "link_account", [sv.opt(account, sv.addr), await this.ownerOk(owner, { type: "LinkAccount", account }, await this.expiry())]);
  }
  /** Owner proves activity: resets the 180-day clock and voids a claim. */
  async heartbeat(owner: PasskeySigner) {
    return this.chain.invoke(this.submitter, this.id, "heartbeat", [await this.ownerOk(owner, { type: "Heartbeat" }, await this.expiry())]);
  }
  async startInheritance(guardian: GuardianKey) {
    return this.chain.invoke(this.submitter, this.id, "start_inheritance", [sv.guardianSig(await this.mldsa(guardian, { type: "StartInheritance" }, await this.expiry()))]);
  }
  async vetoInheritance(owner: PasskeySigner) {
    return this.chain.invoke(this.submitter, this.id, "veto_inheritance", [await this.ownerOk(owner, { type: "VetoInheritance" }, await this.expiry())]);
  }
  executeInheritance = (assets: string[]) => this.chain.invoke(this.submitter, this.id, "execute_inheritance", [sv.vec(assets.map(sv.addr))]);
  /** After 180 days of inactivity: recovery key + one guardian pay the heir at once. */
  async inheritNow(recovery: GuardianKey, guardian: GuardianKey, assets: string[]) {
    const a: sv.VaultAction = { type: "InheritNow", assets };
    const x = await this.expiry();
    return this.chain.invoke(this.submitter, this.id, "inherit_now", [sv.vec(assets.map(sv.addr)), sv.guardianSig(await this.mldsa(recovery, a, x)), sv.guardianSig(await this.mldsa(guardian, a, x))]);
  }

  /** Withdraw `amount` of `asset` to `to`: recovery key + owner passkey. */
  async withdraw(recovery: GuardianKey, owner: PasskeySigner, asset: string, to: string, amount: bigint) {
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
    const oProof = await owner.sign(vaultDigest(this.chain.passphrase, this.id, action, oNonce, expiry));
    return this.chain.invoke(this.submitter, this.id, "withdraw", [
      sv.addr(asset),
      sv.addr(to),
      sv.i128(amount),
      sv.guardianSig(rSig),
      sv.variant("Owner", sv.ownerApproval({ passkey: oProof }, oNonce, expiry)),
    ]);
  }

  /**
   * Withdraw with the Recovery Kit plus one guardian, for when the owner's
   * passkey is gone (the phone was taken and the passkey wasn't synced).
   * Only works if the vault was set up with `recoveryWithGuardian`. A
   * guardian alone can't: the offline recovery key always signs.
   */
  async withdrawWithGuardian(recovery: GuardianKey, guardian: GuardianKey, asset: string, to: string, amount: bigint) {
    const a: sv.VaultAction = { type: "Withdraw", asset, to, amount };
    const x = await this.expiry();
    return this.chain.invoke(this.submitter, this.id, "withdraw", [
      sv.addr(asset),
      sv.addr(to),
      sv.i128(amount),
      sv.guardianSig(await this.mldsa(recovery, a, x)),
      sv.variant("Guardian", sv.guardianSig(await this.mldsa(guardian, a, x))),
    ]);
  }
}
