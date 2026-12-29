/**
 * A typed client for one Lifeboat account: reads, owner actions, guardian
 * actions and the freeze-only key. Wallets use this to add "Protected mode".
 *
 *   const acct = new LifeboatClient(chain, "C...", relayerKeypair);
 *   await acct.queue(owner, usdc, bob, 500_0000000n);           // owner passkey
 *   await acct.veto(guardianKey, id);                           // ML-DSA-65
 *   await acct.rescue(guardianKey, [usdc, xlm]);                // only to the vault
 */
import type { AccountSigner, Chain, InvokeResult, Source } from "./chain.ts";
import { ownerDigest, type Ed25519Key, type GuardianKey, actionDigest } from "./crypto.ts";
import * as sv from "./scval.ts";

/** Contract error codes (lifeboat-common `Error`). */
export const ERRORS: Record<number, string> = {
  1: "InvalidConfig", 2: "InvalidLimits", 10: "UnknownOwnerKey", 11: "WrongProofType",
  20: "Frozen", 21: "OverInstantCap", 22: "Unpriced", 23: "NotAllowed", 24: "ContractCreationDenied",
  25: "BadTransferArgs", 26: "TransferNotFromAccount", 27: "TooManyAllowances", 30: "UnknownGuardian", 31: "StaleNonce",
  32: "SignatureExpired", 33: "DuplicateGuardian", 34: "NotEnoughGuardians", 35: "NoFreezeKey",
  36: "GuardianCannotVetoOwnRemoval", 40: "NoSuchTransfer", 41: "NotPending", 42: "TooEarly",
  43: "Expired", 44: "TooManyOpen", 45: "InvalidAmount", 46: "EarlyApprovalBlocked",
  50: "NoSuchProposal", 51: "ProposalNotPending", 52: "UpgradeNeedsGuardian", 53: "NotTightening",
  54: "WrongProposer", 55: "LastGuardian", 56: "TooManyGuardians",
  57: "ProposalStale", 58: "ProposerNotGuardian", 59: "ProposalNotStale", 60: "NotFrozen", 61: "AlreadyFrozen",
  70: "NoSuchSchedule", 71: "NotDue", 72: "NoHeir", 73: "OwnerStillActive", 74: "NoClaim", 75: "ClaimExists", 80: "NotThisVault",
};

/** Turns "Error(Contract, #21)" in a simulation/host error into "OverInstantCap". */
export function contractErrorName(err: unknown): string | undefined {
  const text = `${(err as { message?: string })?.message ?? ""} ${(err as { detail?: string })?.detail ?? ""} ${String(err)}`;
  // The innermost (last) contract error is the account's own reason.
  const all = [...text.matchAll(/Error\(Contract, #(\d+)\)/g)];
  const m = all[all.length - 1];
  return m ? (ERRORS[Number(m[1])] ?? `#${m[1]}`) : undefined;
}

export interface Status {
  frozen: boolean;
  freeze_changed_at: bigint;
  instant_spent_24h: bigint;
  contact_spent_24h: bigint;
  instant_left: bigint;
  contact_left: bigint;
  open_transfers: number;
  open_proposals: number;
  last_owner_activity: bigint;
  inheritance_after?: bigint;
}

export interface PendingTransfer {
  id: bigint;
  asset: string;
  to: string;
  amount: bigint;
  usd?: bigint;
  created_at: bigint;
  executable_after: bigint;
  expires_at: bigint;
  status: [string];
}

/** An owner key that can authorize account calls (via `__check_auth`). */
export interface Schedule {
  id: bigint;
  spec: { asset: string; to: string; amount: bigint; interval: bigint };
  next_due: bigint;
}

export interface InheritanceClaim {
  started_at: bigint;
  executable_after: bigint;
  started_by: Uint8Array;
}

export interface PasskeySigner {
  readonly publicKey: Uint8Array;
  sign(digest: Uint8Array): sv.WebAuthnSigData | Promise<sv.WebAuthnSigData>;
}
export interface Ed25519Signer {
  readonly publicKey: Uint8Array;
  sign(msg: Uint8Array): Uint8Array | Promise<Uint8Array>;
}
/** An owner key: its index in `config.owners` and a signer (SoftPasskey, a browser passkey, an Ed25519 device key). */
export type OwnerKeyHandle = { index: number } & ({ passkey: PasskeySigner } | { ed25519: Ed25519Signer });

export function ownerSigner(account: string, key: OwnerKeyHandle): AccountSigner {
  return {
    account,
    sign: async (payload) => {
      const d = ownerDigest(account, payload);
      return sv.ownerSignature(key.index, "passkey" in key ? { passkey: await key.passkey.sign(d) } : { ed25519: await key.ed25519.sign(d) });
    },
  };
}

const SIG_TTL_LEDGERS = 500; // ~40 minutes

export class LifeboatClient {
  constructor(
    readonly chain: Chain,
    readonly id: string,
    /** Pays fees and submits; never holds user keys (a relayer in production). */
    readonly submitter: Source,
  ) {}

  private read<T>(fn: string, args: Parameters<Chain["read"]>[3] = []): Promise<T> {
    return this.chain.read(this.submitter.publicKey(), this.id, fn, args) as Promise<T>;
  }

  // ---- views ---------------------------------------------------------------
  status = () => this.read<Status>("status");
  config = () => this.read<Record<string, unknown>>("config");
  pending = () => this.read<PendingTransfer[]>("pending");
  adminPending = () => this.read<Record<string, unknown>[]>("admin_pending");
  getTransfer = (id: bigint) => this.read<PendingTransfer>("get_transfer", [sv.u64(id)]);
  isContact = (who: string) => this.read<boolean>("is_contact", [sv.addr(who)]);
  isAllowed = (contract: string, fn: string) => this.read<boolean>("is_allowed", [sv.addr(contract), sv.sym(fn)]);
  getProposal = (id: bigint) => this.read<Record<string, unknown> | undefined>("get_proposal", [sv.u64(id)]);
  schedules = () => this.read<Schedule[]>("schedules");
  inheritance = () => this.read<InheritanceClaim | undefined>("inheritance");
  /** [instant bucket, contact bucket], USD with 7 decimals. */
  spent24h = () => this.read<[bigint, bigint]>("spent_24h");
  /** v0.3.2+: true if a pending proposal was voided by a later freeze, unfreeze or recovery. */
  isStale = (id: bigint) => this.read<boolean>("is_stale", [sv.u64(id)]);
  /** v0.3.2+: [token, spender] allowances a freeze would revoke. */
  allowances = () => this.read<[string, string][]>("allowances");
  /** v0.3.2+: anyone closes a proposal that can no longer apply. */
  dropStale = (id: bigint) => this.chain.invoke(this.submitter, this.id, "drop_stale", [sv.u64(id)]);
  async nextNonce(keyHashOrPubkey: Uint8Array): Promise<bigint> {
    return BigInt(await this.read<bigint | number>("nonce", [sv.bytes(keyHashOrPubkey)])) + 1n;
  }

  /** Would `amount` of `asset` to `to` go through instantly? Simulation only. */
  async simulateTransfer(owner: OwnerKeyHandle, asset: string, to: string, amount: bigint): Promise<{ instant: boolean; reason?: string }> {
    try {
      await this.chain.simulateWithAuth(this.submitter, asset, "transfer", [sv.addr(this.id), sv.addr(to), sv.i128(amount)], [
        ownerSigner(this.id, owner),
      ]);
      return { instant: true };
    } catch (e) {
      return { instant: false, reason: contractErrorName(e) ?? (e as Error).message };
    }
  }

  // ---- owner -----------------------------------------------------------------
  private owner(owner: OwnerKeyHandle, fn: string, args: Parameters<Chain["invoke"]>[3]): Promise<InvokeResult> {
    return this.chain.invoke(this.submitter, this.id, fn, args, [ownerSigner(this.id, owner)]);
  }
  /** An instant transfer (passes only within the rolling cap). */
  transfer(owner: OwnerKeyHandle, asset: string, to: string, amount: bigint) {
    return this.chain.invoke(this.submitter, asset, "transfer", [sv.addr(this.id), sv.addr(to), sv.i128(amount)], [
      ownerSigner(this.id, owner),
    ]);
  }
  /** Owner gives `spender` an allowance (counted in full against the instant cap; a freeze revokes it). */
  approveSpender(owner: OwnerKeyHandle, asset: string, spender: string, amount: bigint, expirationLedger: number) {
    return this.chain.invoke(this.submitter, asset, "approve", [sv.addr(this.id), sv.addr(spender), sv.i128(amount), sv.u32(expirationLedger)], [
      ownerSigner(this.id, owner),
    ]);
  }
  /** Token allowance this account gave `spender`. */
  allowanceOf = (asset: string, spender: string) =>
    this.chain.read(this.submitter.publicKey(), asset, "allowance", [sv.addr(this.id), sv.addr(spender)]) as Promise<bigint>;
  queue = (o: OwnerKeyHandle, asset: string, to: string, amount: bigint) =>
    this.owner(o, "queue", [sv.addr(asset), sv.addr(to), sv.i128(amount)]);
  cancel = (o: OwnerKeyHandle, id: bigint) => this.owner(o, "cancel", [sv.u64(id)]);
  propose = (o: OwnerKeyHandle, change: sv.AdminChange) => this.owner(o, "propose", [sv.adminChange(change)]);
  cancelProposal = (o: OwnerKeyHandle, id: bigint) => this.owner(o, "cancel_proposal", [sv.u64(id)]);
  tighten = (o: OwnerKeyHandle, limits: sv.Limits) => this.owner(o, "tighten", [sv.limits(limits)]);
  removeContact = (o: OwnerKeyHandle, who: string) => this.owner(o, "remove_contact", [sv.addr(who)]);
  heartbeat = (o: OwnerKeyHandle) => this.owner(o, "heartbeat", []);
  freezeAsOwner = (o: OwnerKeyHandle) => this.owner(o, "freeze", [sv.freezeAuth({ type: "Owner" })]);
  vetoInheritance = (o: OwnerKeyHandle) => this.owner(o, "veto_inheritance", []);
  cancelSchedule = (o: OwnerKeyHandle, id: bigint) => this.owner(o, "cancel_schedule", [sv.u64(id)]);
  disallow = (o: OwnerKeyHandle, contract: string, fn: string) => this.owner(o, "disallow", [sv.addr(contract), sv.sym(fn)]);

  // ---- anyone ----------------------------------------------------------------
  execute = (id: bigint) => this.chain.invoke(this.submitter, this.id, "execute", [sv.u64(id)]);
  apply = (id: bigint, upgradeApproval?: sv.GuardianSig) =>
    this.chain.invoke(this.submitter, this.id, "apply", [sv.u64(id), sv.opt(upgradeApproval, sv.guardianSig)]);
  payScheduled = (id: bigint) => this.chain.invoke(this.submitter, this.id, "pay_scheduled", [sv.u64(id)]);
  executeInheritance = (assets: string[]) =>
    this.chain.invoke(this.submitter, this.id, "execute_inheritance", [sv.vec(assets.map(sv.addr))]);

  // ---- guardian (ML-DSA-65) ----------------------------------------------------
  /** Signs `action` with the guardian's next nonce. Offline signers use `actionDigest` directly. */
  async guardianSign(g: GuardianKey, action: sv.GuardianAction): Promise<sv.GuardianSig> {
    const nonce = await this.nextNonce(g.keyHash);
    const expiry = (await this.chain.latestLedger()) + SIG_TTL_LEDGERS;
    return g.sign(this.chain.passphrase, this.id, action, nonce, expiry);
  }
  private async guardian(fn: string, g: GuardianKey, action: sv.GuardianAction, args: (s: sv.GuardianSig) => Parameters<Chain["invoke"]>[3]) {
    return this.chain.invoke(this.submitter, this.id, fn, args(await this.guardianSign(g, action)));
  }
  veto = (g: GuardianKey, id: bigint) => this.guardian("veto", g, { type: "Veto", id }, (s) => [sv.u64(id), sv.guardianSig(s)]);
  freezeAsGuardian = (g: GuardianKey) =>
    this.guardian("freeze", g, { type: "Freeze" }, (s) => [sv.freezeAuth({ type: "Guardian", sig: s })]);
  unfreeze = (g: GuardianKey, o: OwnerKeyHandle) =>
    this.guardianSign(g, { type: "Unfreeze" }).then((s) => this.owner(o, "unfreeze", [sv.guardianSig(s)]));
  rescue = (g: GuardianKey, assets: string[]) =>
    this.guardian("rescue", g, { type: "Rescue", assets }, (s) => [sv.guardianSig(s), sv.vec(assets.map(sv.addr))]);
  vetoProposal = (g: GuardianKey, id: bigint) =>
    this.guardian("veto_proposal", g, { type: "VetoAdmin", id }, (s) => [sv.u64(id), sv.guardianSig(s)]);
  startInheritance = (g: GuardianKey) =>
    this.guardian("start_inheritance", g, { type: "StartInheritance" }, (s) => [sv.guardianSig(s)]);
  /** A guardian proposes new owner keys after the owner lost every device (7 days, owner can veto). */
  proposeRecovery = (g: GuardianKey, owners: sv.OwnerKey[]) =>
    this.guardian("propose_recovery", g, { type: "ProposeRecovery", owners }, (s) => [sv.vec(owners.map(sv.ownerKey)), sv.guardianSig(s)]);
  /** Applies an upgrade proposal with a guardian's ML-DSA approval. */
  applyUpgrade = async (g: GuardianKey, id: bigint) => this.apply(id, await this.guardianSign(g, { type: "ApproveUpgrade", id }));
  async approve(gs: GuardianKey[], id: bigint) {
    const sigs = [];
    for (const g of gs) sigs.push(await this.guardianSign(g, { type: "Approve", id }));
    return this.chain.invoke(this.submitter, this.id, "guardian_approve", [sv.u64(id), sv.vec(sigs.map(sv.guardianSig))]);
  }
  /** Submits a guardian signature produced elsewhere (air-gapped CLI, guardian PWA). */
  submitGuardian(action: sv.GuardianAction, sig: sv.GuardianSig) {
    switch (action.type) {
      case "Veto":
        return this.chain.invoke(this.submitter, this.id, "veto", [sv.u64(action.id), sv.guardianSig(sig)]);
      case "Freeze":
        return this.chain.invoke(this.submitter, this.id, "freeze", [sv.freezeAuth({ type: "Guardian", sig })]);
      case "Rescue":
        return this.chain.invoke(this.submitter, this.id, "rescue", [sv.guardianSig(sig), sv.vec(action.assets.map(sv.addr))]);
      case "VetoAdmin":
        return this.chain.invoke(this.submitter, this.id, "veto_proposal", [sv.u64(action.id), sv.guardianSig(sig)]);
      case "Approve":
        return this.chain.invoke(this.submitter, this.id, "guardian_approve", [sv.u64(action.id), sv.vec([sv.guardianSig(sig)])]);
      case "StartInheritance":
        return this.chain.invoke(this.submitter, this.id, "start_inheritance", [sv.guardianSig(sig)]);
      case "ProposeRecovery":
        return this.chain.invoke(this.submitter, this.id, "propose_recovery", [sv.vec(action.owners.map(sv.ownerKey)), sv.guardianSig(sig)]);
      default:
        throw new Error(`${action.type} needs more than a guardian signature; use the dedicated method`);
    }
  }

  // ---- freeze-only key (device / Copilot / alert bot) ---------------------------
  async freezeWithKey(k: Ed25519Key) {
    const nonce = await this.nextNonce(k.publicKey);
    const expiry = (await this.chain.latestLedger()) + SIG_TTL_LEDGERS;
    const d = actionDigest(this.chain.passphrase, this.id, { type: "Freeze" }, nonce, expiry);
    return this.chain.invoke(this.submitter, this.id, "freeze", [
      sv.freezeAuth({ type: "FreezeKey", sig: { signature: k.sign(d), nonce, expiryLedger: expiry } }),
    ]);
  }
}
