/**
 * A deliberately ordinary Stellar wallet: one Ed25519 key, sends XLM through
 * the Stellar Asset Contract. Every send is final the moment it's signed.
 * Compare with protected-wallet.ts (see README.md for the diff).
 */
import { Keypair } from "@stellar/stellar-sdk";
import { Chain, scval as sv } from "@lifeboat/sdk";

export class Wallet {
  constructor(
    readonly chain: Chain,
    readonly key: Keypair,
    readonly xlm: string,
  ) {}

  get address() {
    return this.key.publicKey();
  }

  async balance(): Promise<bigint> {
    return BigInt((await this.chain.read(this.address, this.xlm, "balance", [sv.addr(this.address)])) as bigint);
  }

  async send(to: string, stroops: bigint): Promise<string> {
    const r = await this.chain.invoke(this.key, this.xlm, "transfer", [sv.addr(this.address), sv.addr(to), sv.i128(stroops)]);
    return `sent ${r.hash}`;
  }
}
