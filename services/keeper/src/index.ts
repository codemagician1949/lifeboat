/**
 * Keeper:
 *   1. Auto-execute (opt-in): calls `execute(id)` for queued transfers whose
 *      wait is over. Anyone may call `execute`; the contract still checks the
 *      delay, veto and freeze, so the keeper gains no power.
 *   2. TTL: extends the instance TTL of every tracked Lifeboat and vault so
 *      nothing gets archived (contracts also bump themselves on each change).
 *   3. Decoy activity (opt-in): an empty history looks fake,
 *      so the decoy gets small top-ups from a SEPARATE source (a keeper-owned
 *      testnet key, never the main Lifeboat, so there is no on-chain link
 *      between the two) and small everyday spends to a pool of payees.
 *      Trade-off: the owner hands the keeper the decoy's owner key. The decoy
 *      only ever holds a small balance and its instant cap is $25, so that
 *      key can't reach the real money.
 */
import type { Database } from "bun:sqlite";
import { Contract, Keypair, Operation, SorobanDataBuilder, TransactionBuilder, xdr, rpc } from "@stellar/stellar-sdk";
import { Ed25519Key, LifeboatClient, scval as sv, type Chain } from "@lifeboat/sdk";

/** Below this the top-up source is replaced (a round spends at most 80 XLM). */
const TOPUP_MIN = 200n * 10_000_000n;
const XLM = 10_000_000n;
const between = (lo: number, hi: number) => BigInt(Math.floor(lo + Math.random() * (hi - lo)));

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
    db.exec("CREATE TABLE IF NOT EXISTS decoy_optin (account TEXT PRIMARY KEY, seed TEXT, last_tick INTEGER)");
    db.exec("CREATE TABLE IF NOT EXISTS keeper_meta (k TEXT PRIMARY KEY, v TEXT)");
  }

  /** XLM contract, set by the server. */
  xlm = "";

  // ---- decoy activity ----------------------------------------------------------

  private kv(k: string, make: () => string) {
    const row = this.db.query("SELECT v FROM keeper_meta WHERE k = ?").get(k) as { v: string } | null;
    if (row) return row.v;
    const v = make();
    this.db.query("INSERT INTO keeper_meta (k, v) VALUES (?, ?)").run(k, v);
    return v;
  }
  /**
   * The top-up source: its own key, funded by friendbot, unrelated to any
   * Lifeboat. Friendbot funds an account only once, so when this one runs
   * low (every decoy round spends 20-80 XLM) it is replaced by a fresh
   * friendbot-funded key instead of failing every round.
   */
  private async topupSource(): Promise<Keypair> {
    let kp = Keypair.fromSecret(this.kv("topupSecret", () => Keypair.random().secret()));
    await this.chain.fund(kp.publicKey()).catch(() => {});
    if (this.xlm && (await this.xlmBalance(kp.publicKey())) < TOPUP_MIN) {
      kp = Keypair.random();
      await this.chain.fund(kp.publicKey());
      this.db.query("UPDATE keeper_meta SET v = ? WHERE k = 'topupSecret'").run(kp.secret());
      console.log(`keeper: top-up source ran low, switched to a fresh friendbot-funded key ${kp.publicKey().slice(0, 6)}…`);
    }
    return kp;
  }
  private async xlmBalance(addr: string): Promise<bigint> {
    try {
      return BigInt((await this.chain.read(this.key.publicKey(), this.xlm!, "balance", [sv.addr(addr)])) as bigint);
    } catch {
      return 0n;
    }
  }
  /** A few plain addresses that look like a shop, a taxi, airtime... */
  private async payees(): Promise<string[]> {
    const list = JSON.parse(this.kv("payees", () => JSON.stringify(Array.from({ length: 5 }, () => Keypair.random().publicKey())))) as string[];
    for (const p of list) await this.chain.fund(p).catch(() => {});
    return list;
  }

  async decoyOptIn(account: string, seedHex: string) {
    if (!/^[0-9a-f]{64}$/i.test(seedHex)) throw new Error("seed must be 32 bytes hex");
    const k = new Ed25519Key(Buffer.from(seedHex, "hex"));
    const cfg = (await new LifeboatClient(this.chain, account, this.key).config()) as { owners: Record<string, Uint8Array>[] };
    const mine = cfg.owners.some((o) => Object.values(o).some((v) => Buffer.from(v as Uint8Array).equals(Buffer.from(k.publicKey))));
    if (!mine) throw new Error("that key is not this decoy's owner");
    this.db.query("INSERT INTO decoy_optin (account, seed, last_tick) VALUES (?, ?, 0) ON CONFLICT(account) DO UPDATE SET seed = excluded.seed").run(account, seedHex.toLowerCase());
  }
  decoyOptOut(account: string) {
    this.db.query("DELETE FROM decoy_optin WHERE account = ?").run(account);
  }
  decoyOptedIn(account: string) {
    return Boolean(this.db.query("SELECT 1 FROM decoy_optin WHERE account = ?").get(account));
  }

  /** One round of everyday activity: a small top-up, then one or two small spends. */
  async decoyTick(account: string): Promise<string[]> {
    const row = this.db.query("SELECT seed FROM decoy_optin WHERE account = ?").get(account) as { seed: string } | null;
    if (!row || !this.xlm) throw new Error("decoy not opted in");
    const hashes: string[] = [];
    const src = await this.topupSource();
    const top = await this.chain.invoke(src, this.xlm, "transfer", [sv.addr(src.publicKey()), sv.addr(account), sv.i128(between(20, 80) * XLM)]);
    hashes.push(top.hash);
    const payees = await this.payees();
    const owner = { index: 0, ed25519: new Ed25519Key(Buffer.from(row.seed, "hex")) };
    const a = new LifeboatClient(this.chain, account, this.key);
    for (let i = 0; i < 1 + Math.floor(Math.random() * 2); i++) {
      const to = payees[Math.floor(Math.random() * payees.length)]!;
      const r = await a.transfer(owner, this.xlm, to, between(5, 30) * XLM);
      hashes.push(r.hash);
    }
    this.db.query("UPDATE decoy_optin SET last_tick = ? WHERE account = ?").run(Date.now(), account);
    return hashes;
  }

  /** Every decoy whose last round was over `everyMs` ago (with jitter) gets one. */
  async decoyRounds(everyMs: number) {
    for (const { account, last_tick } of this.db.query("SELECT account, last_tick FROM decoy_optin").all() as { account: string; last_tick: number }[]) {
      if (Date.now() - last_tick < everyMs * (0.7 + Math.random() * 0.6)) continue;
      await this.decoyTick(account).then(
        (h) => console.log(`keeper: decoy ${account.slice(0, 6)} activity ${h.length} tx`),
        (e) => console.error(`keeper decoy ${account.slice(0, 6)}:`, (e as Error).message),
      );
    }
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

  run(execEveryMs = 60_000, ttlEveryMs = 6 * 3600_000, decoyEveryMs = 8 * 3600_000) {
    const decoy = async () => {
      await this.decoyRounds(decoyEveryMs).catch(() => {});
      setTimeout(decoy, 15 * 60_000);
    };
    setTimeout(decoy, 60_000);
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
