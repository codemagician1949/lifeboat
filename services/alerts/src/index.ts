/**
 * Alerts: every `queued`, `admin_proposed`, `frozen`, `rescued`,
 * `inheritance_started`, `early_approved`, `vetoed` and `recovery_proposed`
 * event reaches the guardians AND the owner's other devices, so a thief's
 * actions are seen at once (CLAUDE.md §5.9 A4).
 *
 * Channels (all opt-in, all consent-based):
 *   - Telegram bot (TELEGRAM_BOT_TOKEN): `/watch <account>`, `/stop`,
 *     `/freeze <account>`.
 *   - WhatsApp Cloud API (WHATSAPP_TOKEN + WHATSAPP_PHONE_ID): the phone
 *     messages the business number first ("WATCH C…"), which also opens
 *     the 24h window WhatsApp requires for free-form messages. Commands:
 *     WATCH, STOP, FREEZE. Webhook calls are checked against
 *     WHATSAPP_APP_SECRET (X-Hub-Signature-256).
 *   - Web Push (VAPID): the PWA subscribes per account and role (owner or
 *     guardian).
 *   - In-app inbox: /alerts/:account.
 *
 * `/freeze` works only if the owner opted in to give the service the
 * account's freeze-only key (see `FreezeKeys`): that key can freeze and do
 * nothing else, and unfreezing needs the owner plus a guardian.
 */
import { createHmac, timingSafeEqual } from "node:crypto";
import type { Database } from "bun:sqlite";
import * as webpush from "web-push";

export interface AlertEvent {
  id: string;
  contract: string;
  name: string;
  topics: unknown[];
  data: unknown;
  at: string;
  tx: string;
}

export const ALERT_EVENTS = new Set([
  "queued",
  "admin_proposed",
  "frozen",
  "rescued",
  "inheritance_started",
  "early_approved",
  "vetoed",
  "recovery_proposed",
]);

export interface Alert {
  id: string;
  account: string;
  kind: string;
  title: string;
  body: string;
  link: string;
  at: string;
  tx: string;
}

const usd = (v: unknown) => (v == null ? "an unpriced amount" : `$${(Number(v) / 1e7).toFixed(2)}`);
const short = (a: unknown) => (typeof a === "string" ? `${a.slice(0, 4)}…${a.slice(-4)}` : "?");
const ACCOUNT = /^C[A-Z2-7]{55}$/;

export function describe(e: AlertEvent, appUrl: string): Alert {
  const d = (e.data ?? {}) as Record<string, unknown>;
  const id = e.topics[1];
  const link = `${appUrl}/guardian?account=${e.contract}${id != null ? `&transfer=${id}` : ""}`;
  const base = { id: e.id, account: e.contract, kind: e.name, at: e.at, tx: e.tx, link };
  switch (e.name) {
    case "queued":
      return { ...base, title: `Transfer #${id} is waiting`, body: `${usd(d.usd)} to ${short(d.to)} is queued. You can veto it before it leaves.` };
    case "admin_proposed":
      return { ...base, title: "Someone wants to change the rules", body: `A rule change (proposal #${id}) is waiting. If the owner didn't ask for it, veto it.` };
    case "frozen":
      return { ...base, title: "Account frozen", body: `The account was frozen (${["by the owner", "by a guardian", "by the freeze-only key: possible duress"][Number(d.by)] ?? ""}). Only a rescue to the vault can move money now.` };
    case "rescued":
      return { ...base, title: "Funds rescued to the vault", body: `${short(e.topics[1])}: everything moved to the owner's vault.` };
    case "inheritance_started":
      return { ...base, title: "Inheritance started", body: "A guardian started the inheritance switch. The owner has 30 days to veto it." };
    case "early_approved":
      return { ...base, title: `Transfer #${id} released early`, body: "A guardian released a queued transfer before its wait ended." };
    case "vetoed":
      return { ...base, title: `Transfer #${id} vetoed`, body: "A guardian stopped this transfer. The money stays in the account." };
    case "recovery_proposed":
      return { ...base, title: "Owner recovery proposed", body: "A guardian proposed new owner keys. If the owner still has a device, veto it within 7 days." };
    default:
      return { ...base, title: e.name, body: "" };
  }
}

/** Freezes an account with its opted-in freeze-only key. Returns the tx hash. */
export type Freezer = (account: string) => Promise<string>;

/** A message transport, injectable for tests. */
export type Fetch = (url: string, init: { method: string; headers: Record<string, string>; body: string }) => Promise<{ json(): Promise<any>; ok: boolean; status: number }>;

export interface AlertsOptions {
  appUrl: string;
  telegramToken?: string;
  whatsapp?: { token: string; phoneId: string; appSecret?: string; verifyToken?: string; apiBase?: string };
  vapid?: { publicKey: string; privateKey: string; subject: string };
  /** Copilot line appended to queued-transfer alerts. */
  extra?: (e: AlertEvent) => Promise<string | undefined>;
  freezer?: Freezer;
  /** Whether a freeze-only key is on file for this account. */
  canFreeze?: (account: string) => boolean;
  fetch?: Fetch;
  sendPush?: (sub: webpush.PushSubscription, payload: string) => Promise<{ statusCode: number }>;
}

export class Alerts {
  private offset = 0;
  private readonly fetch: Fetch;
  private readonly sendPush: NonNullable<AlertsOptions["sendPush"]>;
  /** Every delivery, for tests and /alerts diagnostics (last 200). */
  readonly sent: { channel: string; to: string; account: string; text: string }[] = [];

  constructor(
    private readonly db: Database,
    private readonly o: AlertsOptions,
  ) {
    db.exec(`
      CREATE TABLE IF NOT EXISTS tg_subs (chat INTEGER, account TEXT, PRIMARY KEY (chat, account));
      CREATE TABLE IF NOT EXISTS wa_subs (phone TEXT, account TEXT, PRIMARY KEY (phone, account));
      CREATE TABLE IF NOT EXISTS push_subs (endpoint TEXT, account TEXT, role TEXT, sub TEXT, PRIMARY KEY (endpoint, account));
    `);
    this.fetch = o.fetch ?? ((url, init) => fetch(url, init));
    if (o.vapid) webpush.setVapidDetails(o.vapid.subject, o.vapid.publicKey, o.vapid.privateKey);
    this.sendPush = o.sendPush ?? ((sub, payload) => webpush.sendNotification(sub, payload, { TTL: 3600, urgency: "high" }));
  }

  get telegram() {
    return Boolean(this.o.telegramToken);
  }
  get whatsapp() {
    return Boolean(this.o.whatsapp);
  }
  get push() {
    return this.o.vapid?.publicKey ?? null;
  }

  private log(channel: string, to: string, account: string, text: string) {
    this.sent.push({ channel, to, account, text });
    if (this.sent.length > 200) this.sent.shift();
  }

  // ---- delivery ----------------------------------------------------------------------

  async onEvent(e: AlertEvent) {
    if (!ALERT_EVENTS.has(e.name)) return;
    const a = describe(e, this.o.appUrl);
    const tg = this.telegram ? (this.db.query("SELECT chat FROM tg_subs WHERE account = ?").all(e.contract) as { chat: number }[]) : [];
    const wa = this.whatsapp ? (this.db.query("SELECT phone FROM wa_subs WHERE account = ?").all(e.contract) as { phone: string }[]) : [];
    const push = this.push ? (this.db.query("SELECT endpoint, role, sub FROM push_subs WHERE account = ?").all(e.contract) as { endpoint: string; role: string; sub: string }[]) : [];
    if (!tg.length && !wa.length && !push.length) return;
    const more = this.o.extra ? await this.o.extra(e).catch(() => undefined) : undefined;
    const freezeHint = this.o.canFreeze?.(e.contract) && e.name !== "frozen" ? `\nNot you? Reply /freeze ${e.contract} to freeze it now.` : "";

    for (const { chat } of tg) {
      const text = `🛟 *${a.title}*\n${a.body}${more ? `\n\n${more}` : ""}${freezeHint}`;
      await this.tg("sendMessage", {
        chat_id: chat,
        text,
        parse_mode: "Markdown",
        reply_markup: { inline_keyboard: [[{ text: "Open guardian app", url: a.link }]] },
      }).then(() => this.log("telegram", String(chat), e.contract, text), (err) => console.error("telegram:", err.message));
    }
    for (const { phone } of wa) {
      const text = `🛟 ${a.title}\n${a.body}${more ? `\n\n${more}` : ""}\n\n${a.link}${freezeHint.replace("/freeze", "FREEZE")}`;
      await this.waSend(phone, text).then(() => this.log("whatsapp", phone, e.contract, text), (err) => console.error("whatsapp:", err.message));
    }
    for (const p of push) {
      const payload = JSON.stringify({ title: a.title, body: more ? `${a.body} ${more}` : a.body, url: a.link, kind: a.kind, account: e.contract, role: p.role, tag: `${e.contract}:${a.kind}:${String(e.topics[1] ?? "")}` });
      try {
        await this.sendPush(JSON.parse(p.sub), payload);
        this.log("push", p.endpoint.slice(0, 40), e.contract, payload);
      } catch (err) {
        const code = (err as { statusCode?: number }).statusCode;
        // 404/410: the browser dropped the subscription.
        if (code === 404 || code === 410) this.db.query("DELETE FROM push_subs WHERE endpoint = ?").run(p.endpoint);
        else console.error("push:", (err as Error).message);
      }
    }
  }

  // ---- web push -------------------------------------------------------------------------

  subscribePush(account: string, role: "owner" | "guardian", sub: webpush.PushSubscription) {
    if (!ACCOUNT.test(account) || !sub?.endpoint?.startsWith("https://") || !sub.keys?.p256dh || !sub.keys?.auth) throw new Error("bad subscription");
    this.db
      .query("INSERT INTO push_subs (endpoint, account, role, sub) VALUES (?, ?, ?, ?) ON CONFLICT(endpoint, account) DO UPDATE SET role = excluded.role, sub = excluded.sub")
      .run(sub.endpoint, account, role, JSON.stringify(sub));
  }
  unsubscribePush(endpoint: string) {
    this.db.query("DELETE FROM push_subs WHERE endpoint = ?").run(endpoint);
  }

  // ---- commands (shared by Telegram and WhatsApp) -----------------------------------------

  /** Handles WATCH / STOP / FREEZE from a chat or phone. Returns the reply. */
  async command(channel: "telegram" | "whatsapp", from: string, text: string): Promise<string> {
    const [rawCmd, rawArg] = text.trim().split(/\s+/);
    const cmd = (rawCmd ?? "").replace(/^\//, "").replace(/@\w+$/, "").toLowerCase();
    // Telegram deep links arrive as "/start watch_C…".
    let arg = rawArg?.replace(/^watch_/i, "");
    const table = channel === "telegram" ? "tg_subs" : "wa_subs";
    const col = channel === "telegram" ? "chat" : "phone";
    const key = channel === "telegram" ? Number(from) : from;
    if (cmd === "freeze" && !arg) {
      // A bare /freeze works when this chat watches exactly one account.
      const rows = this.db.query(`SELECT account FROM ${table} WHERE ${col} = ?`).all(key) as { account: string }[];
      if (rows.length === 1) arg = rows[0]!.account;
      else if (rows.length > 1) return "You watch more than one account. Send /freeze followed by the account address.";
    }
    if ((cmd === "watch" || cmd === "start") && arg && ACCOUNT.test(arg)) {
      this.db.query(`INSERT OR IGNORE INTO ${table} (${col}, account) VALUES (?, ?)`).run(key, arg);
      return `Watching ${arg.slice(0, 6)}…: you'll get every queued transfer, rule change, freeze and rescue.`;
    }
    if (cmd === "stop") {
      this.db.query(`DELETE FROM ${table} WHERE ${col} = ?`).run(key);
      return "Stopped all alerts here.";
    }
    if (cmd === "freeze" && arg && ACCOUNT.test(arg)) {
      // Only someone already watching this account may freeze it from here.
      const watching = this.db.query(`SELECT 1 FROM ${table} WHERE ${col} = ? AND account = ?`).get(key, arg);
      if (!watching) return `Send WATCH ${arg} first. Only people watching an account can freeze it from chat.`;
      if (!this.o.freezer || !this.o.canFreeze?.(arg)) return "This account hasn't turned on chat freezing. Freeze it from the app, or ask a guardian.";
      try {
        const hash = await this.o.freezer(arg);
        return `Frozen. Nothing can leave except a rescue to the vault. Unfreezing needs the owner plus a guardian. Tx ${hash.slice(0, 10)}…`;
      } catch (e) {
        return `Couldn't freeze: ${(e as Error).message}`;
      }
    }
    return channel === "telegram"
      ? "Send /watch <Lifeboat account C…> to get alerts, /freeze <account> to freeze it, /stop to unsubscribe."
      : "Send WATCH <Lifeboat account C…> to get alerts, FREEZE <account> to freeze it, STOP to unsubscribe.";
  }

  // ---- Telegram ----------------------------------------------------------------------------

  private async tg(method: string, body: Record<string, unknown>) {
    const r = await this.fetch(`https://api.telegram.org/bot${this.o.telegramToken}/${method}`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(body),
    });
    return (await r.json()) as { ok: boolean; result?: any };
  }

  /** Long-polls Telegram for commands. */
  run() {
    if (!this.o.telegramToken) return;
    const loop = async () => {
      try {
        const r = await this.tg("getUpdates", { offset: this.offset, timeout: 25 });
        for (const u of r.result ?? []) {
          this.offset = u.update_id + 1;
          const chat: number | undefined = u.message?.chat?.id;
          if (!chat) continue;
          const reply = await this.command("telegram", String(chat), u.message?.text ?? "");
          await this.tg("sendMessage", { chat_id: chat, text: reply });
        }
      } catch (err) {
        console.error("telegram poll:", (err as Error).message);
        await Bun.sleep(5000);
      }
      setTimeout(loop, 100);
    };
    void loop();
  }

  // ---- WhatsApp Cloud API ----------------------------------------------------------------------

  private async waSend(phone: string, text: string) {
    const w = this.o.whatsapp!;
    const r = await this.fetch(`${w.apiBase ?? "https://graph.facebook.com/v21.0"}/${w.phoneId}/messages`, {
      method: "POST",
      headers: { "content-type": "application/json", authorization: `Bearer ${w.token}` },
      body: JSON.stringify({ messaging_product: "whatsapp", to: phone, type: "text", text: { body: text.slice(0, 4000), preview_url: false } }),
    });
    if (!r.ok) throw new Error(`whatsapp ${r.status}: ${JSON.stringify(await r.json().catch(() => ({})))}`);
  }

  /** GET webhook verification (hub.challenge). */
  waVerify(params: URLSearchParams): string | null {
    const w = this.o.whatsapp;
    if (!w?.verifyToken) return null;
    return params.get("hub.mode") === "subscribe" && params.get("hub.verify_token") === w.verifyToken ? params.get("hub.challenge") : null;
  }

  /** POST webhook: inbound messages. `raw` is the exact body (for the signature check). */
  async waWebhook(raw: string, signature: string | null): Promise<number> {
    const w = this.o.whatsapp;
    if (!w) return 404;
    if (w.appSecret) {
      const want = "sha256=" + createHmac("sha256", w.appSecret).update(raw).digest("hex");
      const got = signature ?? "";
      if (got.length !== want.length || !timingSafeEqual(Buffer.from(got), Buffer.from(want))) return 401;
    }
    const body = JSON.parse(raw) as any;
    for (const entry of body.entry ?? [])
      for (const ch of entry.changes ?? [])
        for (const m of ch.value?.messages ?? []) {
          if (m.type !== "text" || !m.from) continue;
          const reply = await this.command("whatsapp", m.from, m.text?.body ?? "");
          await this.waSend(m.from, reply).catch((e) => console.error("whatsapp:", e.message));
        }
    return 200;
  }
}
