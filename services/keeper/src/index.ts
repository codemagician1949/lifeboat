/**
 * Keeper:
 *   1. Auto-execute (opt-in): calls `execute(id)` for queued transfers whose
 *      wait is over. Anyone may call `execute`; the contract still checks the
 *      delay, veto and freeze, so the keeper gains no power.
 *   2. TTL: extends the instance TTL of every tracked Lifeboat and vault so
 *      nothing gets archived (contracts also bump themselves on each change).
 */
import type { Database } from "bun:sqlite";
import { Contract, Keypair, Operation, SorobanDataBuilder, TransactionBuilder, xdr, rpc } from "@stellar/stellar-sdk";
import { LifeboatClient, type Chain } from "@lifeboat/sdk";

const TTL_TARGET = 17_280 * 120; // ~120 days
const TTL_WHEN_BELOW = 17_280 * 60;

export class Keeper {
  constructor(
    private readonly chain: Chain,
    private readonly key: Keypair,
    private readonly db: Database,
    private readonly tracked: () => string[],
  ) {
    db.exec("CREATE TABLE IF NOT EXISTS keeper_optin (account TEXT PRIMARY KEY, since TEXT)");
  }

  optIn(account: string) {
    this.db.query("INSERT OR IGNORE INTO keeper_optin (account, since) VALUES (?, ?)").run(account, new Date().toISOString());
  }
  optOut(account: string) {
    this.db.query("DELETE FROM keeper_optin WHERE account = ?").run(account);
  }
  optedIn(account: string) {
    return Boolean(this.db.query("SELECT 1 FROM keeper_optin WHERE account = ?").get(account));
  }

  async executeReady(): Promise<string[]> {
    const done: string[] = [];
    const now = BigInt(Math.floor(Date.now() / 1000));
    for (const { account } of this.db.query("SELECT account FROM keeper_optin").all() as { account: string }[]) {
      const a = new LifeboatClient(this.chain, account, this.key);
      try {
        const st = await a.status();
        if (st.frozen) continue;
        for (const t of await a.pending()) {
          if (t.executable_after <= now && t.expires_at >= now) {
            const r = await a.execute(t.id);
            done.push(r.hash);
            console.log(`keeper: executed ${account.slice(0, 6)}#${t.id} ${r.hash}`);
          }
        }
      } catch (e) {
        console.error(`keeper: ${account.slice(0, 6)}:`, (e as Error).message);
      }
    }
    return done;
  }

  /** Extends a contract instance's TTL if it is below the threshold. */
  async extendIfNeeded(contract: string): Promise<string | undefined> {
    const key = new Contract(contract).getFootprint();
    const entry = await this.chain.server.getContractData(contract, xdr.ScVal.scvLedgerKeyContractInstance(), rpc.Durability.Persistent);
    const latest = await this.chain.latestLedger();
    if (entry.liveUntilLedgerSeq && entry.liveUntilLedgerSeq - latest > TTL_WHEN_BELOW) return undefined;
    const account = await this.chain.server.getAccount(this.key.publicKey());
    const tx = new TransactionBuilder(account, { fee: "100000", networkPassphrase: this.chain.passphrase })
      .setSorobanData(new SorobanDataBuilder().setReadOnly([key]).build())
      .addOperation(Operation.extendFootprintTtl({ extendTo: TTL_TARGET }))
      .setTimeout(60)
      .build();
    const ready = await this.chain.server.prepareTransaction(tx);
    ready.sign(this.key);
    const sent = await this.chain.server.sendTransaction(ready);
    return sent.hash;
  }

  async extendAll() {
    for (const c of this.tracked()) {
      try {
        const h = await this.extendIfNeeded(c);
        if (h) console.log(`keeper: extended TTL of ${c.slice(0, 6)} (${h})`);
      } catch (e) {
        console.error(`keeper ttl ${c.slice(0, 6)}:`, (e as Error).message);
      }
    }
  }

  run(execEveryMs = 60_000, ttlEveryMs = 6 * 3600_000) {
    const exec = async () => {
      await this.executeReady().catch(() => {});
      setTimeout(exec, execEveryMs);
    };
    const ttl = async () => {
      await this.extendAll().catch(() => {});
      setTimeout(ttl, ttlEveryMs);
    };
    setTimeout(exec, 10_000);
    setTimeout(ttl, 30_000);
  }
}
