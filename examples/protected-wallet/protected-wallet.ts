/**
 * The same wallet in "Protected mode": the key stays the same and the UI
 * stays the same, but money lives in a Lifeboat. Small sends are still
 * instant. Big ones wait, and a guardian can veto them.
 */
import { Keypair } from "@stellar/stellar-sdk";
import { Chain, scval as sv, protect, protectedSend, type Protected, type ProtectOptions } from "@lifeboat/sdk";

export class Wallet {
  constructor(
    readonly chain: Chain,
    readonly key: Keypair,
    readonly xlm: string,
    readonly lifeboat: Protected,
  ) {}

  /** One-time upgrade: deploy a Lifeboat owned by this key, then move funds in. */
  static async upgrade(chain: Chain, key: Keypair, xlm: string, setup: Omit<ProtectOptions, "chain" | "submitter" | "owner">) {
    return new Wallet(chain, key, xlm, await protect({ chain, submitter: key, owner: key, ...setup }));
  }

  get address() {
    return this.lifeboat.client.id;
  }

  async balance(): Promise<bigint> {
    return BigInt((await this.chain.read(this.key.publicKey(), this.xlm, "balance", [sv.addr(this.address)])) as bigint);
  }

  async send(to: string, stroops: bigint): Promise<string> {
    const r = await protectedSend(this.lifeboat, this.xlm, to, stroops);
    return r.mode === "instant" ? `sent ${r.hash}` : `waiting #${r.id}: your guardian can stop it (${r.reason})`;
  }
}
