/**
 * Alerts: every `queued`, `admin_proposed`, `frozen`, `rescued` and
 * `inheritance_started` event reaches the guardians AND the owner's other
 * devices, so a thief's actions are seen at once.
 *
 * Channels:
 *   - Telegram bot (TELEGRAM_BOT_TOKEN): `/watch <account>` subscribes a chat.
 *   - In-app inbox: the web app reads the same feed from /alerts/:account.
 * Each alert carries a deep link to the guardian screen and, for queued
 * transfers, the Copilot's explanation.
 *
 * Not built: WhatsApp and Web Push (planned; see README "What's not done").
 */
import type { Database } from "bun:sqlite";

export interface AlertEvent {
  id: string;
  contract: string;
  name: string;
  topics: unknown[];
  data: unknown;
  at: string;
  tx: string;
}

export const ALERT_EVENTS = new Set(["queued", "admin_proposed", "frozen", "rescued", "inheritance_started", "early_approved", "vetoed"]);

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
    default:
      return { ...base, title: e.name, body: "" };
  }
}

export class Alerts {
  private offset = 0;
  constructor(
    private readonly db: Database,
    private readonly appUrl: string,
    private readonly token = process.env.TELEGRAM_BOT_TOKEN,
    private readonly extra?: (e: AlertEvent) => Promise<string | undefined>,
  ) {
    db.exec("CREATE TABLE IF NOT EXISTS tg_subs (chat INTEGER, account TEXT, PRIMARY KEY (chat, account))");
  }

  get telegram() {
    return Boolean(this.token);
  }

  private async tg(method: string, body: Record<string, unknown>) {
    const r = await fetch(`https://api.telegram.org/bot${this.token}/${method}`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(body),
    });
    return (await r.json()) as { ok: boolean; result?: any };
  }

  async onEvent(e: AlertEvent) {
    if (!ALERT_EVENTS.has(e.name) || !this.token) return;
    const a = describe(e, this.appUrl);
    const chats = this.db.query("SELECT chat FROM tg_subs WHERE account = ?").all(e.contract) as { chat: number }[];
    if (!chats.length) return;
    const more = this.extra ? await this.extra(e).catch(() => undefined) : undefined;
    const text = `🛟 *${a.title}*\n${a.body}${more ? `\n\n${more}` : ""}`;
    for (const { chat } of chats) {
      await this.tg("sendMessage", {
        chat_id: chat,
        text,
        parse_mode: "Markdown",
        reply_markup: { inline_keyboard: [[{ text: "Open guardian app", url: a.link }]] },
      }).catch((err) => console.error("telegram:", err.message));
    }
  }

  /** Long-polls Telegram for /watch and /stop commands. */
  run() {
    if (!this.token) return;
    const loop = async () => {
      try {
        const r = await this.tg("getUpdates", { offset: this.offset, timeout: 25 });
        for (const u of r.result ?? []) {
          this.offset = u.update_id + 1;
          const msg = u.message;
          const text: string = msg?.text ?? "";
          const chat: number | undefined = msg?.chat?.id;
          if (!chat) continue;
          const [cmd, arg] = text.trim().split(/\s+/);
          if ((cmd === "/watch" || cmd === "/start") && arg && /^C[A-Z2-7]{55}$/.test(arg)) {
            this.db.query("INSERT OR IGNORE INTO tg_subs (chat, account) VALUES (?, ?)").run(chat, arg);
            await this.tg("sendMessage", { chat_id: chat, text: `Watching ${arg.slice(0, 6)}…: you'll get every queued transfer, rule change, freeze and rescue.` });
          } else if (cmd === "/stop") {
            this.db.query("DELETE FROM tg_subs WHERE chat = ?").run(chat);
            await this.tg("sendMessage", { chat_id: chat, text: "Stopped all alerts for this chat." });
          } else {
            await this.tg("sendMessage", { chat_id: chat, text: "Send /watch <Lifeboat account C…> to get alerts. /stop to unsubscribe." });
          }
        }
      } catch (err) {
        console.error("telegram poll:", (err as Error).message);
        await Bun.sleep(5000);
      }
      setTimeout(loop, 100);
    };
    void loop();
  }
}
