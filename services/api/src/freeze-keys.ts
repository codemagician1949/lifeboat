/**
 * Opt-in custody of an account's FREEZE-ONLY key, for the alert bots'
 * `/freeze` command and the Copilot's optional auto-freeze (CLAUDE.md §5.6,
 * §5.9 A4).
 *
 * That key can call `freeze()` and nothing else. If this service is
 * compromised, the worst case is an unwanted freeze; unfreezing needs the
 * owner plus a guardian (or the owner alone after 72h, vetoable).
 *
 * A key is accepted only if its public half equals the account's on-chain
 * `freeze_key`. Opting out needs the same key (proof of possession), so a
 * stranger can't switch off someone's chat freeze.
 */
import type { Database } from "bun:sqlite";
import { Ed25519Key, LifeboatClient, type Chain, type Source } from "@lifeboat/sdk";

const hex = (b: Uint8Array) => Buffer.from(b).toString("hex");

export class FreezeKeys {
  constructor(
    private readonly db: Database,
    private readonly chain: Chain,
    private readonly submitter: Source,
  ) {
    db.exec("CREATE TABLE IF NOT EXISTS freeze_keys (account TEXT PRIMARY KEY, seed TEXT, copilot INTEGER, added_at TEXT)");
  }

  private async check(account: string, seedHex: string): Promise<Ed25519Key> {
    if (!/^[0-9a-f]{64}$/i.test(seedHex)) throw new Error("seed must be 32 bytes hex");
    const k = new Ed25519Key(Buffer.from(seedHex, "hex"));
    const cfg = (await new LifeboatClient(this.chain, account, this.submitter).config()) as { freeze_key?: Uint8Array | null };
    if (!cfg.freeze_key || hex(new Uint8Array(cfg.freeze_key)) !== hex(k.publicKey)) throw new Error("that is not this account's freeze-only key");
    return k;
  }

  async optIn(account: string, seedHex: string, copilot = false) {
    await this.check(account, seedHex);
    this.db
      .query("INSERT INTO freeze_keys (account, seed, copilot, added_at) VALUES (?, ?, ?, ?) ON CONFLICT(account) DO UPDATE SET seed = excluded.seed, copilot = excluded.copilot")
      .run(account, seedHex.toLowerCase(), copilot ? 1 : 0, new Date().toISOString());
    return this.state(account);
  }

  async optOut(account: string, seedHex: string) {
    await this.check(account, seedHex);
    this.db.query("DELETE FROM freeze_keys WHERE account = ?").run(account);
    return this.state(account);
  }

  has = (account: string) => Boolean(this.db.query("SELECT 1 FROM freeze_keys WHERE account = ?").get(account));
  copilot = (account: string) => Boolean((this.db.query("SELECT copilot FROM freeze_keys WHERE account = ?").get(account) as { copilot: number } | null)?.copilot);
  state = (account: string) => ({ chatFreeze: this.has(account), copilotAutoFreeze: this.copilot(account) });

  /** Freezes `account` with its stored key. Returns the tx hash. */
  async freeze(account: string): Promise<string> {
    const row = this.db.query("SELECT seed FROM freeze_keys WHERE account = ?").get(account) as { seed: string } | null;
    if (!row) throw new Error("no freeze-only key on file");
    const a = new LifeboatClient(this.chain, account, this.submitter);
    if ((await a.status()).frozen) throw new Error("already frozen");
    const r = await a.freezeWithKey(new Ed25519Key(Buffer.from(row.seed, "hex")));
    return r.hash;
  }
}
