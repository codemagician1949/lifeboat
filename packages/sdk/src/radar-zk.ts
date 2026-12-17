/**
 * Anonymous scam-radar reports (Semaphore v4, Groth16 over BN254).
 *
 * A guardian of an established Lifeboat joins the radar's anonymous group
 * once, with a Semaphore identity commitment. Later it can report a scam
 * address with a zero-knowledge proof that says "one of the group's members
 * reports this address" without saying which member, so the report does not
 * reveal which family was targeted.
 *
 * - message = target(address), scope = target(address): one report per member
 *   per address, ever (the nullifier is Poseidon(scope, secret)).
 * - The contract recomputes both from the address, so a proof made for one
 *   address can't be used to report another.
 *
 * BN254 is not post-quantum. This path only adds privacy to an advisory
 * signal; every path that can move money or change rules stays on ML-DSA.
 */
import { sha256 } from "@noble/hashes/sha2.js";
import { keccak_256 } from "@noble/hashes/sha3.js";
import { Address } from "@stellar/stellar-sdk";

export const ZK_MSG_DOMAIN = "LIFEBOAT-RADAR-ZK-MSG-v1";
export const ZK_SCOPE_DOMAIN = "LIFEBOAT-RADAR-ZK-SCOPE-v1";
export const ZK_IDENTITY_DOMAIN = "LIFEBOAT-ZK-IDENTITY-v1";
/** Depths whose official Semaphore verification keys the contract embeds. */
export const ZK_MAX_DEPTH = 10;

const enc = new TextEncoder();

function toBig(b: Uint8Array): bigint {
  let x = 0n;
  for (const v of b) x = (x << 8n) | BigInt(v);
  return x;
}

export function fieldBytes(x: bigint): Uint8Array {
  const out = new Uint8Array(32);
  for (let i = 31; i >= 0; i--) {
    out[i] = Number(x & 0xffn);
    x >>= 8n;
  }
  return out;
}

/** sha256(domain || ScVal XDR of the address) with the top byte cleared (fits the field). */
function tagged(domain: string, target: string): bigint {
  const xdr = new Uint8Array(Address.fromString(target).toScVal().toXDR());
  const m = new Uint8Array(domain.length + xdr.length);
  m.set(enc.encode(domain), 0);
  m.set(xdr, domain.length);
  const h = sha256(m);
  h[0] = 0;
  return toBig(h);
}

export const radarMessage = (target: string): bigint => tagged(ZK_MSG_DOMAIN, target);
export const radarScope = (target: string): bigint => tagged(ZK_SCOPE_DOMAIN, target);

/** Semaphore's hash(): keccak256 of the 32-byte value, shifted right by 8. */
export const semaphoreHash = (x: bigint): bigint => toBig(keccak_256(fieldBytes(x))) >> 8n;

const hex = (b: Uint8Array) => Array.from(b, (v) => v.toString(16).padStart(2, "0")).join("");

type Coord = string | bigint | number;
type Pair = readonly (Coord | undefined)[] | undefined;
const fe = (x: Coord | undefined): bigint => {
  if (x === undefined) throw new Error("missing curve coordinate");
  return BigInt(x);
};
const fh = (x: Coord | undefined) => hex(fieldBytes(fe(x)));

/** Soroban BN254 encodings: G1 = X‖Y (64 bytes), G2 = Xc1‖Xc0‖Yc1‖Yc0 (128 bytes). */
export function g1Hex(p: Pair): string {
  return fh(p?.[0]) + fh(p?.[1]);
}
/** `p` is snarkjs's [[x.c0, x.c1], [y.c0, y.c1]]. */
export function g2Hex(p: readonly Pair[]): string {
  return fh(p[0]?.[1]) + fh(p[0]?.[0]) + fh(p[1]?.[1]) + fh(p[1]?.[0]);
}

/** What `report_anon` takes, hex-encoded. */
export interface AnonReport {
  depth: number;
  root: string;
  nullifier: string;
  a: string;
  b: string;
  c: string;
}

/**
 * Prove membership and build the report for `target`. `members` are the
 * group's commitments in join order (read them from the contract).
 * Loads @semaphore-protocol/* lazily: they pull in snarkjs and download the
 * official proving key for the group's depth on first use.
 */
export async function proveAnonReport(
  privateKey: string,
  members: bigint[],
  target: string,
): Promise<AnonReport> {
  const [{ Identity }, { Group }, { generateProof, unpackGroth16Proof }] = await Promise.all([
    import("@semaphore-protocol/identity"),
    import("@semaphore-protocol/group"),
    import("@semaphore-protocol/proof"),
  ]);
  const id = new Identity(privateKey);
  const group = new Group(members);
  if (group.indexOf(id.commitment) < 0) throw new Error("this guardian has not joined the anonymous group");
  const proof = await generateProof(id, group, radarMessage(target), radarScope(target));
  const u = unpackGroth16Proof(proof.points);
  return {
    depth: proof.merkleTreeDepth,
    root: fh(proof.merkleTreeRoot),
    nullifier: fh(proof.nullifier),
    a: g1Hex(u.pi_a),
    b: g2Hex(u.pi_b),
    c: g1Hex(u.pi_c),
  };
}

/**
 * A guardian's anonymous-reporting secret for one account, derived from its
 * ML-DSA key: sha256 of its (deterministic) signature over
 * sha256("LIFEBOAT-ZK-IDENTITY-v1" || account). Only the key holder can
 * compute it, it comes back from the same key backup, and it never leaves
 * the device. No contract ever accepts a signature over this digest.
 */
export function zkSecret(g: { signDigest(d: Uint8Array): Uint8Array }, account: string): string {
  const d = sha256(new Uint8Array([...enc.encode(ZK_IDENTITY_DOMAIN), ...enc.encode(account)]));
  return hex(sha256(g.signDigest(d)));
}

/** A guardian's Semaphore identity commitment, from its private key. */
export async function identityCommitment(privateKey: string): Promise<bigint> {
  const { Identity } = await import("@semaphore-protocol/identity");
  return new Identity(privateKey).commitment;
}

/** The Semaphore libraries themselves (lazy), for scripts and tests. */
export async function semaphoreLib() {
  const [identity, group, proof] = await Promise.all([
    import("@semaphore-protocol/identity"),
    import("@semaphore-protocol/group"),
    import("@semaphore-protocol/proof"),
  ]);
  return {
    Identity: identity.Identity,
    Group: group.Group,
    generateProof: proof.generateProof,
    verifyProof: proof.verifyProof,
  };
}
