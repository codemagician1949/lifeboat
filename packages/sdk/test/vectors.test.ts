/**
 * The SDK must build exactly the bytes the contracts verify. Every entry in
 * test-vectors/vectors.json was computed by the Rust contracts
 * (contracts/test-vectors/tests/vectors.rs); here we recompute each one.
 */
import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { sha256 } from "@noble/hashes/sha2.js";
import {
  actionDigest,
  deployDigest,
  Ed25519Key,
  GuardianKey,
  networkId,
  radarDigest,
  radarJoinDigest,
  radarMessage,
  radarScope,
  semaphoreHash,
  ownerDigest,
  SoftPasskey,
  vaultDigest,
  DEFAULT_LIMITS,
  type scval,
} from "../src/index.ts";

const V: Record<string, string> = JSON.parse(
  readFileSync(fileURLToPath(new URL("../../../test-vectors/vectors.json", import.meta.url)), "utf8"),
);
const PASSPHRASE = "Test SDF Network ; September 2015";
const ACCOUNT = "CA5EU53L7ERJUXA6RPSL2MFVOPNCKAPOUZ4VKVJC4WQU4ZIPOKC3YN5M";
const VAULT = "CDKHTSYVDRAC5LOKOJCUUUB37VVKNZ2YDXLAJBYTKE2EQXGUTE4DUJS5";
const FACTORY = "CBIH7Z5BU5JCRHKGNGPNB2VO467AXGC4QEW32SOFHB35VCJE46NQWZRU";
const PRICE_GUARD = "CA7PYEED35GT37U377O4JL4CV7G3UER5FV3T6UOXMGWY5MH3TVODWYE3";
const XLM = "CDLZFC3SYJYDZT7K67VZ75HPJVIEUVNIXF47ZG2FB2RMQQVU2HHGCYSC";
const USDC = "CBIELTK6YBZJU5UP2WWQEUCYKLPU6AUNZ2BQ4WWFEIE3USCIHMXQDAMA";
const PERSON = "GAUCAYSQQFBPPVJWTAXWIE5GWUDP2QJGTNUAFTN5CYY6KOMO6EWK7SHF";
const NONCE = 5n;
const EXPIRY = 123_456;

const seed = (b: number) => new Uint8Array(32).fill(b);
const hex = (b: Uint8Array) => Buffer.from(b).toString("hex");
const g1 = new GuardianKey(seed(1));
const g2 = new GuardianKey(seed(2));
const passkey = new SoftPasskey(seed(3));
const device2 = new Ed25519Key(seed(4));
const owners: scval.OwnerKey[] = [{ passkey: passkey.publicKey }, { ed25519: device2.publicKey }];
const config: scval.Config = {
  owners,
  guardians: [g1.keyHash, g2.keyHash],
  freezeKey: new Ed25519Key(seed(5)).publicKey,
  vault: VAULT,
  heir: PERSON,
  priceGuard: PRICE_GUARD,
  limits: DEFAULT_LIMITS,
};

describe("keys", () => {
  test("network id", () => expect(hex(networkId(PASSPHRASE))).toBe(V.network_id!));
  test("ML-DSA-65 key from seed (FIPS 204 keygen)", () => expect(hex(g1.keyHash)).toBe(V.guardian1_key_hash!));
  test("passkey public key", () => expect(hex(passkey.publicKey)).toBe(V.passkey_public_key!));
  test("ed25519 public key", () => expect(hex(device2.publicKey)).toBe(V.ed25519_public_key!));
});

describe("guardian action digests", () => {
  const actions: [string, scval.GuardianAction][] = [
    ["veto", { type: "Veto", id: 7n }],
    ["freeze", { type: "Freeze" }],
    ["unfreeze", { type: "Unfreeze" }],
    ["rescue", { type: "Rescue", assets: [USDC, XLM] }],
    ["approve", { type: "Approve", id: 9n }],
    ["veto_admin", { type: "VetoAdmin", id: 3n }],
    ["approve_upgrade", { type: "ApproveUpgrade", id: 4n }],
    ["propose_recovery", { type: "ProposeRecovery", owners }],
    ["start_inheritance", { type: "StartInheritance" }],
  ];
  for (const [name, action] of actions) {
    test(name, () => expect(hex(actionDigest(PASSPHRASE, ACCOUNT, action, NONCE, EXPIRY))).toBe(V[`action.${name}`]!));
  }
  test("ML-DSA-65 signature is identical to the Rust signer's (deterministic, nido context)", () => {
    const sig = g1.signDigest(actionDigest(PASSPHRASE, ACCOUNT, { type: "Veto", id: 7n }, NONCE, EXPIRY));
    expect(hex(sha256(sig))).toBe(V["mldsa.veto_signature_sha256"]!);
  });
});

test("owner (passkey) digest", () => {
  expect(hex(ownerDigest(ACCOUNT, seed(9)))).toBe(V.owner_digest!);
});

describe("vault digests", () => {
  const actions: [string, scval.VaultAction][] = [
    ["withdraw", { type: "Withdraw", asset: USDC, to: PERSON, amount: 1_234_567n }],
    ["set_heir_some", { type: "SetHeir", heir: PERSON }],
    ["set_heir_none", { type: "SetHeir", heir: null }],
    ["heartbeat", { type: "Heartbeat" }],
    ["start_inheritance", { type: "StartInheritance" }],
    ["veto_inheritance", { type: "VetoInheritance" }],
    ["inherit_now", { type: "InheritNow", assets: [USDC, XLM] }],
    ["link_account_some", { type: "LinkAccount", account: ACCOUNT }],
    ["link_account_none", { type: "LinkAccount", account: null }],
  ];
  for (const [name, action] of actions) {
    test(name, () => expect(hex(vaultDigest(PASSPHRASE, VAULT, action, NONCE, EXPIRY))).toBe(V[`vault.${name}`]!));
  }
});

test("factory deploy digest (front-running protection)", () => {
  expect(hex(deployDigest(PASSPHRASE, FACTORY, config))).toBe(V.deploy_digest!);
});

describe("scam radar", () => {
  const RADAR = "CDGMO65JNJQM7XFA342YQ5YQ2D7B6WZIESMKZDADCOXSI2AD6WZSHGQO";
  const PERSON = "GAUCAYSQQFBPPVJWTAXWIE5GWUDP2QJGTNUAFTN5CYY6KOMO6EWK7SHF";
  const be = (x: bigint) => x.toString(16).padStart(64, "0");
  test("named report digest", () => {
    expect(hex(radarDigest(PASSPHRASE, RADAR, ACCOUNT, 7n, 123_456))).toBe(V["radar.report"]!);
  });
  test("anonymous-group join digest", () => {
    expect(hex(radarJoinDigest(PASSPHRASE, RADAR, ACCOUNT, new Uint8Array(32).fill(0x11), 123_456))).toBe(V["radar.join"]!);
  });
  test("zero-knowledge message and scope signals are bound to the target", () => {
    expect(be(semaphoreHash(radarMessage(PERSON)))).toBe(V["radar.zk_message_hash"]!);
    expect(be(semaphoreHash(radarScope(PERSON)))).toBe(V["radar.zk_scope_hash"]!);
  });
});

test("every vector is covered", () => {
  expect(Object.keys(V).length).toBe(4 + 9 + 1 + 1 + 9 + 1 + 4);
});
