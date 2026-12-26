/**
 * ScVal encoders for Lifeboat contract types.
 *
 * They mirror `#[contracttype]` exactly, because the guardian and owner
 * digests hash these bytes:
 * - a struct is an `ScMap` with `Symbol` keys in sorted order;
 * - an enum variant is an `ScVec` of `[Symbol(name), ...fields]`;
 * - `Option<T>` is `Void` for `None`, otherwise the value itself.
 */
import { Address, nativeToScVal, xdr } from "@stellar/stellar-sdk";

export type Hex = string;

export const sym = (s: string) => xdr.ScVal.scvSymbol(s);
export const u32 = (n: number) => xdr.ScVal.scvU32(n);
export const u64 = (n: bigint | number) => nativeToScVal(BigInt(n), { type: "u64" });
export const i128 = (n: bigint | number) => nativeToScVal(BigInt(n), { type: "i128" });
export const bytes = (b: Uint8Array) => xdr.ScVal.scvBytes(Buffer.from(b));
export const addr = (a: string) => new Address(a).toScVal();
export const str = (s: string) => xdr.ScVal.scvString(s);
export const vec = (items: xdr.ScVal[]) => xdr.ScVal.scvVec(items);
export const bool = (b: boolean) => xdr.ScVal.scvBool(b);
export const none = () => xdr.ScVal.scvVoid();
export const opt = <T>(v: T | null | undefined, enc: (v: T) => xdr.ScVal) => (v == null ? none() : enc(v));

/** A `#[contracttype]` struct: keys are sorted, as the host requires. */
export function struct(fields: Record<string, xdr.ScVal>): xdr.ScVal {
  const keys = Object.keys(fields).sort();
  return xdr.ScVal.scvMap(
    keys.map((k) => new xdr.ScMapEntry({ key: sym(k), val: fields[k]! })),
  );
}

/** A `#[contracttype]` enum variant. */
export const variant = (name: string, ...fields: xdr.ScVal[]) => vec([sym(name), ...fields]);

// ---- Lifeboat types ----------------------------------------------------------

export type OwnerKey = { passkey: Uint8Array } | { ed25519: Uint8Array };

export const ownerKey = (k: OwnerKey) =>
  "passkey" in k ? variant("Passkey", bytes(k.passkey)) : variant("Ed25519", bytes(k.ed25519));

export interface WebAuthnSigData {
  signature: Uint8Array; // 64 bytes, low-S
  authenticatorData: Uint8Array;
  clientData: Uint8Array;
}

export type OwnerProof = { passkey: WebAuthnSigData } | { ed25519: Uint8Array };

export const ownerSignature = (key: number, proof: OwnerProof) =>
  struct({
    key: u32(key),
    proof:
      "passkey" in proof
        ? variant(
            "Passkey",
            struct({
              authenticator_data: bytes(proof.passkey.authenticatorData),
              client_data: bytes(proof.passkey.clientData),
              signature: bytes(proof.passkey.signature),
            }),
          )
        : variant("Ed25519", bytes(proof.ed25519)),
  });

export type GuardianAction =
  | { type: "Veto"; id: bigint }
  | { type: "Freeze" }
  | { type: "Unfreeze" }
  | { type: "Rescue"; assets: string[] }
  | { type: "Approve"; id: bigint }
  | { type: "VetoAdmin"; id: bigint }
  | { type: "ApproveUpgrade"; id: bigint }
  | { type: "ProposeRecovery"; owners: OwnerKey[] }
  | { type: "StartInheritance" };

export function guardianAction(a: GuardianAction): xdr.ScVal {
  switch (a.type) {
    case "Veto":
    case "Approve":
    case "VetoAdmin":
    case "ApproveUpgrade":
      return variant(a.type, u64(a.id));
    case "Rescue":
      return variant("Rescue", vec(a.assets.map(addr)));
    case "ProposeRecovery":
      return variant("ProposeRecovery", vec(a.owners.map(ownerKey)));
    default:
      return variant(a.type);
  }
}

export interface GuardianSig {
  publicKey: Uint8Array; // 1952 bytes
  signature: Uint8Array; // 3309 bytes
  nonce: bigint;
  expiryLedger: number;
}

export const guardianSig = (g: GuardianSig) =>
  struct({
    expiry_ledger: u32(g.expiryLedger),
    nonce: u64(g.nonce),
    public_key: bytes(g.publicKey),
    signature: bytes(g.signature),
  });

export interface FreezeKeySig {
  signature: Uint8Array;
  nonce: bigint;
  expiryLedger: number;
}

export type FreezeAuth =
  | { type: "Owner" }
  | { type: "Guardian"; sig: GuardianSig }
  | { type: "FreezeKey"; sig: FreezeKeySig };

export function freezeAuth(f: FreezeAuth): xdr.ScVal {
  if (f.type === "Owner") return variant("Owner");
  if (f.type === "Guardian") return variant("Guardian", guardianSig(f.sig));
  return variant(
    "FreezeKey",
    struct({ expiry_ledger: u32(f.sig.expiryLedger), nonce: u64(f.sig.nonce), signature: bytes(f.sig.signature) }),
  );
}

export interface Limits {
  instantCap: bigint;
  contactCap: bigint;
  tier1Max: bigint;
  tier2Max: bigint;
  delay1: bigint;
  delay2: bigint;
  delay3: bigint;
  twoGuardianAbove: bigint;
}

export const USD = 10_000_000n;
export const DAY = 86_400n;

export const DEFAULT_LIMITS: Limits = {
  instantCap: 100n * USD,
  contactCap: 500n * USD,
  tier1Max: 1_000n * USD,
  tier2Max: 10_000n * USD,
  delay1: DAY,
  delay2: 2n * DAY,
  delay3: 3n * DAY,
  twoGuardianAbove: 1_000n * USD,
};

export const limits = (l: Limits) =>
  struct({
    contact_cap: i128(l.contactCap),
    delay1: u64(l.delay1),
    delay2: u64(l.delay2),
    delay3: u64(l.delay3),
    instant_cap: i128(l.instantCap),
    tier1_max: i128(l.tier1Max),
    tier2_max: i128(l.tier2Max),
    two_guardian_above: i128(l.twoGuardianAbove),
  });

export interface Config {
  owners: OwnerKey[];
  guardians: Uint8Array[]; // sha256(ML-DSA public key)
  freezeKey: Uint8Array | null;
  vault: string;
  heir: string | null;
  priceGuard: string;
  limits: Limits;
}

export const config = (c: Config) =>
  struct({
    freeze_key: opt(c.freezeKey, bytes),
    guardians: vec(c.guardians.map(bytes)),
    heir: opt(c.heir, addr),
    limits: limits(c.limits),
    owners: vec(c.owners.map(ownerKey)),
    price_guard: addr(c.priceGuard),
    vault: addr(c.vault),
  });

export interface ScheduleSpec {
  asset: string;
  to: string;
  amount: bigint;
  interval: bigint;
}

export type AdminChange =
  | { type: "SetLimits"; limits: Limits }
  | { type: "AddContact"; contact: string }
  | { type: "AddGuardian"; keyHash: Uint8Array }
  | { type: "RemoveGuardian"; keyHash: Uint8Array }
  | { type: "SetVault"; vault: string }
  | { type: "SetHeir"; heir: string | null }
  | { type: "SetAllowed"; contract: string; fn: string; on: boolean }
  | { type: "SetPriceGuard"; guard: string }
  | { type: "SetFreezeKey"; key: Uint8Array | null }
  | { type: "AddSchedule"; spec: ScheduleSpec }
  | { type: "Upgrade"; wasmHash: Uint8Array }
  | { type: "Unfreeze" };

export function adminChange(c: AdminChange): xdr.ScVal {
  switch (c.type) {
    case "SetLimits":
      return variant(c.type, limits(c.limits));
    case "AddContact":
      return variant(c.type, addr(c.contact));
    case "AddGuardian":
    case "RemoveGuardian":
      return variant(c.type, bytes(c.keyHash));
    case "SetVault":
      return variant(c.type, addr(c.vault));
    case "SetHeir":
      return variant(c.type, opt(c.heir, addr));
    case "SetAllowed":
      return variant(c.type, addr(c.contract), sym(c.fn), bool(c.on));
    case "SetPriceGuard":
      return variant(c.type, addr(c.guard));
    case "SetFreezeKey":
      return variant(c.type, opt(c.key, bytes));
    case "AddSchedule":
      return variant(
        c.type,
        struct({ amount: i128(c.spec.amount), asset: addr(c.spec.asset), interval: u64(c.spec.interval), to: addr(c.spec.to) }),
      );
    case "Upgrade":
      return variant(c.type, bytes(c.wasmHash));
    case "Unfreeze":
      return variant(c.type);
  }
}

// ---- price-guard constructor -------------------------------------------------

export type PriceSource =
  | { type: "Fixed"; usd: bigint }
  | { type: "ReflectorSymbol"; oracle: string; symbol: string }
  | { type: "ReflectorAsset"; oracle: string; asset: string }
  | { type: "RedStone"; adapter: string; feed: string; decimals: number };

export function priceSource(s: PriceSource): xdr.ScVal {
  switch (s.type) {
    case "Fixed":
      return variant("Fixed", i128(s.usd));
    case "ReflectorSymbol":
      return variant("ReflectorSymbol", addr(s.oracle), sym(s.symbol));
    case "ReflectorAsset":
      return variant("ReflectorAsset", addr(s.oracle), addr(s.asset));
    case "RedStone":
      return variant("RedStone", addr(s.adapter), str(s.feed), u32(s.decimals));
  }
}

export interface AssetConfig {
  asset: string;
  decimals: number;
  sources: PriceSource[];
  minSources: number;
}

export const priceGuardArgs = (maxAge: bigint, maxSpreadBps: number, assets: AssetConfig[]) => [
  struct({ max_age: u64(maxAge), max_spread_bps: u32(maxSpreadBps) }),
  vec(
    assets.map((a) =>
      vec([
        addr(a.asset),
        struct({ decimals: u32(a.decimals), min_sources: u32(a.minSources), sources: vec(a.sources.map(priceSource)) }),
      ]),
    ),
  ),
];

// ---- owner proof (factory deploy, vault approvals) -------------------------------

export const ownerProof = (proof: OwnerProof) =>
  "passkey" in proof
    ? variant(
        "Passkey",
        struct({
          authenticator_data: bytes(proof.passkey.authenticatorData),
          client_data: bytes(proof.passkey.clientData),
          signature: bytes(proof.passkey.signature),
        }),
      )
    : variant("Ed25519", bytes(proof.ed25519));

// ---- vault --------------------------------------------------------------------------

export interface VaultConfig {
  owner: OwnerKey;
  recoveryKey: Uint8Array; // sha256(ML-DSA-65 recovery public key)
  guardians: Uint8Array[];
  recoveryWithGuardian: boolean;
  heir: string | null;
}

export const vaultConfig = (v: VaultConfig) =>
  struct({
    guardians: vec(v.guardians.map(bytes)),
    heir: opt(v.heir, addr),
    owner: ownerKey(v.owner),
    recovery_key: bytes(v.recoveryKey),
    recovery_with_guardian: bool(v.recoveryWithGuardian),
  });

export type VaultAction =
  | { type: "Withdraw"; asset: string; to: string; amount: bigint }
  | { type: "SetHeir"; heir: string | null }
  | { type: "Heartbeat" }
  | { type: "StartInheritance" }
  | { type: "VetoInheritance" }
  | { type: "InheritNow"; assets: string[] }
  | { type: "LinkAccount"; account: string | null };

export function vaultAction(a: VaultAction): xdr.ScVal {
  switch (a.type) {
    case "Withdraw":
      return variant("Withdraw", addr(a.asset), addr(a.to), i128(a.amount));
    case "SetHeir":
      return variant("SetHeir", opt(a.heir, addr));
    case "InheritNow":
      return variant("InheritNow", vec(a.assets.map(addr)));
    case "LinkAccount":
      return variant("LinkAccount", opt(a.account, addr));
    default:
      return variant(a.type);
  }
}

export const ownerApproval = (proof: OwnerProof, nonce: bigint, expiryLedger: number) =>
  struct({ expiry_ledger: u32(expiryLedger), nonce: u64(nonce), proof: ownerProof(proof) });
