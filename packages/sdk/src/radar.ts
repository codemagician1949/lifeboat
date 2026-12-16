/**
 * The shared scam radar: advisory warnings about recipient addresses,
 * built from guardian vetoes across every Lifeboat. It can never block or
 * move funds.
 */
import type { Chain, Source } from "./chain.ts";
import { radarDigest, type GuardianKey } from "./crypto.ts";
import * as sv from "./scval.ts";

export interface RadarScore {
  /** Basis points: 10_000 = one fully established report. */
  score: number;
  flagged: boolean;
  reporters: number;
  established: number;
  last_report_at: bigint;
  appeal?: string;
}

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
}
