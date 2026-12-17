/**
 * Indexer: Soroban RPC `getEvents` -> SQLite. Follows the factory (new
 * Lifeboats announce themselves with `account_deployed`), every known
 * account and the vault. Serves history, spend and global stats.
 *
 * Every Lifeboat event has a stable name (topic 0): queued, executed,
 * cancelled, vetoed, early_approved, frozen, unfrozen, rescued,
 * admin_proposed, admin_applied, admin_cancelled, admin_vetoed,
 * limits_tightened, contact_removed, scheduled_paid, inheritance_started, ...
 */
import { Database } from "bun:sqlite";
import { Address, scValToNative, xdr, type rpc } from "@stellar/stellar-sdk";
import type { Chain } from "@lifeboat/sdk";

export interface EventRow {
  id: string;
  ledger: number;
  at: string;
  contract: string;
  name: string;
  topics: unknown[];
  data: unknown;
  tx: string;
}

const json = (v: unknown) => JSON.stringify(v, (_k, x) => (typeof x === "bigint" ? x.toString() : x instanceof Uint8Array ? Buffer.from(x).toString("hex") : x));
const RETENTION_LEDGERS = 17_280 * 6; // testnet RPC keeps ~7 days

export class Indexer {
  readonly db: Database;
  private listeners = new Set<(e: EventRow) => void>();
  private pendingBackfill = new Set<string>();
  private transferBackfill = new Set<string>();
  /** Token contracts (XLM, USDC SACs) whose transfers in/out of Lifeboats are recorded. */
  tokens: string[] = [];

  constructor(readonly chain: Chain, file = process.env.INDEXER_DB ?? "lifeboat-indexer.sqlite") {
    this.db = new Database(file, { create: true });
    this.db.exec(`
      PRAGMA journal_mode = WAL;
      CREATE TABLE IF NOT EXISTS events (id TEXT PRIMARY KEY, ledger INTEGER, at TEXT, contract TEXT, name TEXT, topics TEXT, data TEXT, tx TEXT);
      CREATE INDEX IF NOT EXISTS ev_contract ON events(contract, ledger);
      CREATE INDEX IF NOT EXISTS ev_name ON events(name);
      CREATE TABLE IF NOT EXISTS contracts (id TEXT PRIMARY KEY, kind TEXT, added_at TEXT);
      CREATE TABLE IF NOT EXISTS meta (k TEXT PRIMARY KEY, v TEXT);
    `);
    // Who created each Lifeboat (visitor / team / script). Rows from before this column existed stay NULL and count as ours.
    const cols = this.db.query("PRAGMA table_info(contracts)").all() as { name: string }[];
    if (!cols.some((c) => c.name === "source")) this.db.exec("ALTER TABLE contracts ADD COLUMN source TEXT");
    if (!this.meta("sourceTrackingSince")) this.setMeta("sourceTrackingSince", new Date().toISOString());
  }

  onEvent(f: (e: EventRow) => void) {
    this.listeners.add(f);
  }

  track(id: string, kind = "account") {
    const r = this.db.query("INSERT OR IGNORE INTO contracts (id, kind, added_at) VALUES (?, ?, ?)").run(id, kind, new Date().toISOString());
    if (r.changes) this.pendingBackfill.add(id);
  }

  /** Labels a Lifeboat's creator once; a later label never overwrites the first. */
  setSource(id: string, source: "visitor" | "team" | "script") {
    this.track(id, "account");
    this.db.query("UPDATE contracts SET source = ? WHERE id = ? AND source IS NULL").run(source, id);
  }

  contracts(kind?: string): string[] {
    const rows = (kind ? this.db.query("SELECT id FROM contracts WHERE kind = ?").all(kind) : this.db.query("SELECT id FROM contracts").all()) as { id: string }[];
    return rows.map((r) => r.id);
  }

  private meta(k: string): string | undefined {
    return (this.db.query("SELECT v FROM meta WHERE k = ?").get(k) as { v: string } | null)?.v;
  }
  private setMeta(k: string, v: string) {
    this.db.query("INSERT INTO meta (k, v) VALUES (?, ?) ON CONFLICT(k) DO UPDATE SET v = excluded.v").run(k, v);
  }

  private store(e: rpc.Api.EventResponse): EventRow | undefined {
    const topics = e.topic.map((t) => scValToNative(t));
    const name = typeof topics[0] === "string" ? topics[0] : "unknown";
    const row: EventRow = {
      id: e.id,
      ledger: e.ledger,
      at: e.ledgerClosedAt,
      contract: e.contractId?.contractId() ?? "",
      name,
      topics,
      data: scValToNative(e.value),
      tx: e.txHash,
    };
    const r = this.db
      .query("INSERT OR IGNORE INTO events (id, ledger, at, contract, name, topics, data, tx) VALUES (?, ?, ?, ?, ?, ?, ?, ?)")
      .run(row.id, row.ledger, row.at, row.contract, row.name, json(row.topics), json(row.data), row.tx);
    if (!r.changes) return undefined;
    // New Lifeboats announce themselves through the factory.
    if (name === "account_deployed") {
      const d = row.data as Record<string, unknown>;
      const acct = (d?.account as string) ?? (topics.find((t) => typeof t === "string" && /^C[A-Z2-7]{55}$/.test(t)) as string | undefined);
      if (acct) this.track(acct, "account");
    }
    return row;
  }

  private async fetchRange(ids: string[], startLedger: number, endLedger: number) {
    const out: EventRow[] = [];
    for (let i = 0; i < ids.length; i += 25) {
      const chunk = ids.slice(i, i + 25);
      const filters: rpc.Api.EventFilter[] = [];
      for (let j = 0; j < chunk.length; j += 5) filters.push({ type: "contract", contractIds: chunk.slice(j, j + 5) });
      // RPC scans a bounded window per request and hands back a cursor; follow it
      // until the cursor reaches endLedger (cursor = TOID; ledger = TOID >> 32).
      let req: rpc.Api.GetEventsRequest = { filters, startLedger, limit: 200 };
      let prev = "";
      for (let page = 0; page < 200; page++) {
        const res: rpc.Api.GetEventsResponse = await this.chain.server.getEvents(req);
        for (const e of res.events) {
          const row = this.store(e);
          if (row) out.push(row);
        }
        const cursorLedger = Number(BigInt(res.cursor.split("-")[0] ?? "0") >> 32n);
        if (res.cursor === prev || (cursorLedger >= endLedger && res.events.length < 200)) break;
        prev = res.cursor;
        req = { filters, cursor: res.cursor, limit: 200 };
      }
    }
    return out;
  }

  /**
   * Plain token transfers to or from Lifeboats (instant sends, incoming
   * payments, rescues seen from the token side). SAC transfer topics are
   * [transfer, from, to, asset]; we filter by the account in topic 1 or 2.
   * Stored under the account as `transfer_in` / `transfer_out`.
   */
  private async fetchTransfers(accounts: string[], startLedger: number, endLedger: number) {
    if (!this.tokens.length || !accounts.length) return [];
    const out: EventRow[] = [];
    const T = xdr.ScVal.scvSymbol("transfer").toXDR("base64");
    const A = (a: string) => new Address(a).toScVal().toXDR("base64");
    const mine = new Set(accounts);
    // RPC refuses topic-filtered scans that take too long (~10 s); start with
    // 5k-ledger windows and halve on refusal.
    let WINDOW = 5_000;
    for (let j = 0; j < accounts.length; j += 2) {
      const pair = accounts.slice(j, j + 2);
      const filters: rpc.Api.EventFilter[] = [
        { type: "contract", contractIds: this.tokens.slice(0, 5), topics: pair.flatMap((a) => [[T, A(a), "*", "*"], [T, "*", A(a), "*"]]) },
      ];
      for (let w = startLedger; w <= endLedger; ) {
        const wEnd = Math.min(w + WINDOW, endLedger + 1);
        let req = { filters, startLedger: w, endLedger: wEnd, limit: 200 } as unknown as rpc.Api.GetEventsRequest;
        let refused = false;
        for (let page = 0; page < 50; page++) {
          let res: rpc.Api.GetEventsResponse;
          try {
            res = await this.chain.server.getEvents(req);
          } catch (e) {
            if (/processing limit/.test((e as Error).message) && WINDOW > 500) {
              WINDOW = Math.floor(WINDOW / 2);
              refused = true;
              break;
            }
            throw e;
          }
          for (const e of res.events) {
            const topics = e.topic.map((t) => scValToNative(t));
            const [from, to] = [String(topics[1]), String(topics[2])];
            const raw = scValToNative(e.value) as unknown;
            const amount = typeof raw === "object" && raw && "amount" in raw ? (raw as { amount: bigint }).amount : raw;
            // CAP-84: a payment to a muxed address (W… / M…) carries the id here (e.g. an exchange deposit tag).
            const mux = typeof raw === "object" && raw && "to_muxed_id" in raw ? (raw as { to_muxed_id: unknown }).to_muxed_id : undefined;
            for (const [who, name] of [[from, "transfer_out"], [to, "transfer_in"]] as const) {
              if (!mine.has(who)) continue;
              const row: EventRow = {
                id: `${e.id}:${name}`,
                ledger: e.ledger,
                at: e.ledgerClosedAt,
                contract: who,
                name,
                topics: [name, from, to],
                data: { from, to, amount, token: e.contractId?.contractId() ?? "", ...(mux != null && name === "transfer_in" ? { muxedId: String(mux) } : {}) },
                tx: e.txHash,
              };
              const r = this.db
                .query("INSERT OR IGNORE INTO events (id, ledger, at, contract, name, topics, data, tx) VALUES (?, ?, ?, ?, ?, ?, ?, ?)")
                .run(row.id, row.ledger, row.at, row.contract, row.name, json(row.topics), json(row.data), row.tx);
              if (r.changes) out.push(row);
            }
          }
          if (res.events.length < 200) break;
          req = { filters, cursor: res.cursor, endLedger: wEnd, limit: 200 } as unknown as rpc.Api.GetEventsRequest;
        }
        if (!refused) w = wEnd;
      }
    }
    return out;
  }

  /** One polling step: new events for everything tracked, plus backfill for newly tracked contracts. */
  async poll(): Promise<EventRow[]> {
    const latest = await this.chain.latestLedger();
    const last = Number(this.meta("lastLedger") ?? latest - RETENTION_LEDGERS);
    const fresh: EventRow[] = [];
    const backfill = [...this.pendingBackfill];
    this.pendingBackfill.clear();
    const all = this.contracts().filter((c) => !backfill.includes(c));
    const oldest = latest - RETENTION_LEDGERS + 100;
    try {
      if (backfill.length) fresh.push(...(await this.fetchRange(backfill, Math.max(oldest, latest - RETENTION_LEDGERS + 100), latest)));
      if (all.length && last < latest) fresh.push(...(await this.fetchRange(all, Math.max(oldest, last + 1), latest)));
      for (const b of backfill) this.transferBackfill.add(b);
    } catch (e) {
      for (const b of backfill) this.pendingBackfill.add(b);
      throw e;
    }
    this.setMeta("lastLedger", String(latest));
    fresh.sort((a, b) => a.ledger - b.ledger);
    for (const r of fresh) for (const f of this.listeners) f(r);
    return fresh;
  }

  /**
   * Token transfers run in their own loop: topic-filtered scans are slower,
   * and must never delay Lifeboat events (alerts depend on those).
   */
  async pollTransfers(): Promise<EventRow[]> {
    const latest = await this.chain.latestLedger();
    const accts = new Set(this.contracts("account"));
    const last = Number(this.meta("lastTransferLedger") ?? latest - 1);
    const backfill = [...this.transferBackfill].filter((a) => accts.has(a));
    this.transferBackfill.clear();
    const all = [...accts].filter((a) => !backfill.includes(a));
    const fresh: EventRow[] = [];
    try {
      // New accounts: the last 2 days only (topic scans are slow).
      if (backfill.length) fresh.push(...(await this.fetchTransfers(backfill, latest - 2 * 17_280, latest)));
      if (all.length && last < latest) fresh.push(...(await this.fetchTransfers(all, last + 1, latest)));
    } catch (e) {
      for (const b of backfill) this.transferBackfill.add(b);
      throw e;
    }
    this.setMeta("lastTransferLedger", String(latest));
    fresh.sort((a, b) => a.ledger - b.ledger);
    for (const r of fresh) for (const f of this.listeners) f(r);
    return fresh;
  }

  run(intervalMs = 6_000) {
    const transfers = async () => {
      try {
        await this.pollTransfers();
      } catch (e) {
        console.error("indexer transfers:", (e as Error).message);
      }
      setTimeout(transfers, intervalMs);
    };
    void transfers();
    const tick = async () => {
      try {
        await this.poll();
      } catch (e) {
        console.error("indexer:", (e as Error).message);
      }
      setTimeout(tick, intervalMs);
    };
    void tick();
  }

  // ---- queries ------------------------------------------------------------------

  private rows(sql: string, ...p: (string | number)[]): EventRow[] {
    return (this.db.query(sql).all(...p) as Record<string, string | number>[]).map((r) => ({
      id: r.id as string,
      ledger: r.ledger as number,
      at: r.at as string,
      contract: r.contract as string,
      name: r.name as string,
      topics: JSON.parse(r.topics as string),
      data: JSON.parse(r.data as string),
      tx: r.tx as string,
    }));
  }

  history(contract: string, limit = 100): EventRow[] {
    return this.rows("SELECT * FROM events WHERE contract = ? ORDER BY ledger DESC, id DESC LIMIT ?", contract, limit);
  }

  since(contract: string, afterId: string): EventRow[] {
    return this.rows("SELECT * FROM events WHERE contract = ? AND id > ? ORDER BY ledger ASC, id ASC", contract, afterId);
  }

  /** Outflow history for the Copilot: executed transfers and instant payments seen from this account. */
  outflows(contract: string): { to: string; amount: string; at: string }[] {
    return this.history(contract, 500)
      .filter((e) => e.name === "executed")
      .map((e) => {
        const d = e.data as Record<string, string>;
        return { to: d.to ?? "", amount: d.amount ?? "0", at: e.at };
      });
  }

  /** Public stats (E3). Testnet numbers, always labelled as such by the app. */
  stats() {
    const count = (name: string) => (this.db.query("SELECT COUNT(*) AS n FROM events WHERE name = ?").get(name) as { n: number }).n;
    const accounts = (this.db.query("SELECT COUNT(*) AS n FROM contracts WHERE kind = 'account'").get() as { n: number }).n;
    // Guardian response time: queued -> vetoed for the same account and id.
    const pairs = this.db
      .query(
        `SELECT q.at AS qa, v.at AS va FROM events q JOIN events v
           ON q.contract = v.contract AND v.name = 'vetoed'
          AND json_extract(v.topics, '$[1]') = json_extract(q.topics, '$[1]')
        WHERE q.name = 'queued'`,
      )
      .all() as { qa: string; va: string }[];
    const secs = pairs.map((p) => (Date.parse(p.va) - Date.parse(p.qa)) / 1000).sort((a, b) => a - b);
    const median = secs.length ? secs[Math.floor(secs.length / 2)] : null;
    const protectedUsd = (this.db.query("SELECT data FROM events WHERE name = 'queued'").all() as { data: string }[]).reduce((s, r) => {
      const usd = JSON.parse(r.data).usd;
      return s + (usd ? Number(usd) / 1e7 : 0);
    }, 0);
    const bySource = (where: string) => (this.db.query(`SELECT COUNT(*) AS n FROM contracts WHERE kind = 'account' AND ${where}`).get() as { n: number }).n;
    return {
      network: "testnet",
      accounts,
      // Outside = created in the web app by someone other than us. Everything else is ours:
      // our test runs and devices ("team"), scripts, demo accounts, and anything from before labels existed.
      createdBy: { outside: bySource("source = 'visitor'"), ours: bySource("(source IS NULL OR source != 'visitor')"), since: this.meta("sourceTrackingSince") },
      queued: count("queued"),
      vetoed: count("vetoed"),
      earlyApproved: count("early_approved"),
      frozen: count("frozen"),
      rescued: count("rescued"),
      scamReports: count("reported"),
      appeals: count("appealed"),
      adminVetoed: count("admin_vetoed"),
      usdHeldForReview: Math.round(protectedUsd * 100) / 100,
      medianVetoSeconds: median,
    };
  }
}
