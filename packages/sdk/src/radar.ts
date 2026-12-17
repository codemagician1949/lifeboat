/**
 * The shared scam radar: advisory warnings about recipient addresses,
 * built from guardian vetoes across every Lifeboat. It can never block or
 * move funds.
 */
import type { Chain, Source } from "./chain.ts";
import { radarDigest, radarJoinDigest, type GuardianKey } from "./crypto.ts";
import { fieldBytes, identityCommitment, proveAnonReport, type AnonReport } from "./radar-zk.ts";
import * as sv from "./scval.ts";

export interface RadarScore {
  /** Basis points: 10_000 = one fully established report. */
  score: number;
  flagged: boolean;
  reporters: number;
  established: number;
  last_report_at: bigint;
  appeal?: string;
  /** How many of `reporters` reported anonymously (Semaphore proofs). */
  anonymous: number;
}

export interface RadarGroup {
  size: number;
  depth: number;
  /** Hex, big-endian. */
  root: string;
}

const unhex = (h: string) => Uint8Array.from(h.match(/../g)!.map((b) => parseInt(b, 16)));
const toHex = (b: Uint8Array) => Array.from(b, (v) => v.toString(16).padStart(2, "0")).join("");

export class RadarClient {
  constructor(readonly chain: Chain, readonly id: string, readonly submitter: Source) {}

  async score(target: string): Promise<RadarScore> {
    const r = (await this.chain.read(this.submitter.publicKey(), this.id, "score", [sv.addr(target)])) as Record<string, unknown>;
    return {
      score: Number(r.score),
      flagged: Boolean(r.flagged),
      reporters: Number(r.reporters),
      established: Number(r.established),
      last_report_at: BigInt(r.last_report_at as bigint),
      appeal: (r.appeal as string | undefined) ?? undefined,
      anonymous: Number(r.anonymous ?? 0),
    };
  }

  /** A guardian of `account` reports the recipient of its vetoed transfer `transferId`. */
  async report(g: GuardianKey, account: string, transferId: bigint, ttlLedgers = 500) {
    const expiry = (await this.chain.latestLedger()) + ttlLedgers;
    const sig: sv.GuardianSig = {
      publicKey: g.publicKey,
      signature: g.signDigest(radarDigest(this.chain.passphrase, this.id, account, transferId, expiry)),
      nonce: 0n,
      expiryLedger: expiry,
    };
    return this.chain.invoke(this.submitter, this.id, "report", [sv.addr(account), sv.u64(transferId), sv.guardianSig(sig)]);
  }

  async group(): Promise<RadarGroup> {
    const g = (await this.chain.read(this.submitter.publicKey(), this.id, "group")) as Record<string, unknown>;
    return { size: Number(g.size), depth: Number(g.depth), root: toHex(new Uint8Array(g.root as Uint8Array)) };
  }

  /** Every member's commitment, in join order (what a prover rebuilds the tree from). */
  async members(): Promise<bigint[]> {
    const out: bigint[] = [];
    for (;;) {
      const page = (await this.chain.read(this.submitter.publicKey(), this.id, "members", [
        sv.u32(out.length),
        sv.u32(200),
      ])) as Uint8Array[];
      for (const m of page) out.push(BigInt("0x" + toHex(new Uint8Array(m))));
      if (page.length < 200) return out;
    }
  }

  /**
   * A guardian of `account` puts its Semaphore identity (derived from
   * `zkSecret`, which never leaves the device) in the anonymous group.
   * Joining is public; later reports are not linked to it.
   */
  async join(g: GuardianKey, account: string, zkSecret: string, ttlLedgers = 500) {
    const commitment = fieldBytes(await identityCommitment(zkSecret));
    const expiry = (await this.chain.latestLedger()) + ttlLedgers;
    const sig: sv.GuardianSig = {
      publicKey: g.publicKey,
      signature: g.signDigest(radarJoinDigest(this.chain.passphrase, this.id, account, commitment, expiry)),
      nonce: 0n,
      expiryLedger: expiry,
    };
    return this.chain.invoke(this.submitter, this.id, "join", [sv.addr(account), sv.bytes(commitment), sv.guardianSig(sig)]);
  }

  /** Build the zero-knowledge proof for reporting `target` (slow: seconds; downloads the proving key once). */
  async proveReport(zkSecret: string, target: string): Promise<AnonReport> {
    return proveAnonReport(zkSecret, await this.members(), target);
  }

  private anonArgs(target: string, p: AnonReport) {
    return [
      sv.addr(target),
      sv.u32(p.depth),
      sv.bytes(unhex(p.root)),
      sv.bytes(unhex(p.nullifier)),
      sv.bytes(unhex(p.a)),
      sv.bytes(unhex(p.b)),
      sv.bytes(unhex(p.c)),
    ];
  }

  /** Does the proof check out on-chain (read-only simulation)? */
  async verifyAnon(target: string, p: AnonReport): Promise<boolean> {
    return Boolean(await this.chain.read(this.submitter.publicKey(), this.id, "verify_anon", this.anonArgs(target, p)));
  }

  /** Submit an anonymous report. Use a relayer as the submitter, or the source account names you. */
  async reportAnon(target: string, p: AnonReport) {
    return this.chain.invoke(this.submitter, this.id, "report_anon", this.anonArgs(target, p));
  }
}
