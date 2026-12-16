/**
 * Lifeboat MCP tools. Read tools answer questions about an account; the two
 * write tools (queue_transfer, propose_contact) hold NO keys: they return an
 * approval link the owner opens and signs with their own passkey, and even
 * then the result waits (a queued transfer, a 24h contact) and any guardian
 * can veto it. No tool can bypass the policy, because none can sign.
 */
export interface ToolsOptions {
  api: string;
  appUrl: string;
  fetch?: typeof fetch;
}

const ACCOUNT = /^C[A-Z2-7]{55}$/;
const DEST = /^[GC][A-Z2-7]{55}$|^M[A-Z2-7]{68}$/;

export class LifeboatTools {
  private readonly f: typeof fetch;
  constructor(private readonly o: ToolsOptions) {
    this.f = o.fetch ?? fetch;
  }

  private async get<T>(path: string): Promise<T> {
    const r = await this.f(`${this.o.api}${path}`);
    const j = (await r.json()) as T & { error?: string };
    if (!r.ok) throw new Error(j.error ?? `${path}: ${r.status}`);
    return j;
  }
  private async post<T>(path: string, body: unknown): Promise<T> {
    const r = await this.f(`${this.o.api}${path}`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
    const j = (await r.json()) as T & { error?: string };
    if (!r.ok) throw new Error(j.error ?? `${path}: ${r.status}`);
    return j;
  }
  private acct(a: string) {
    if (!ACCOUNT.test(a)) throw new Error("account must be a Lifeboat contract address (C…)");
    return a;
  }

  getStatus = (account: string) => this.get(`/status/${this.acct(account)}`);
  listPending = (account: string) => this.get(`/pending/${this.acct(account)}`);
  getPolicy = (account: string) => this.get(`/policy/${this.acct(account)}`);

  simulateTransfer(account: string, to: string, usd?: number, amount?: string, asset?: string) {
    if (!DEST.test(to)) throw new Error("to must be a Stellar address (G…, C… or M…)");
    if (usd == null && amount == null) throw new Error("give usd or amount");
    return this.post<{ outcome: string; reason: string; delaySeconds?: number; amountUsd: number | null }>("/simulate", { account: this.acct(account), to, usd, amount, asset });
  }

  explainTransfer = (account: string, transferId: number, lang = "en") => this.post("/copilot/explain", { account: this.acct(account), transferId: String(transferId), lang });

  /** Builds an owner-approval request. Nothing is signed or sent here. */
  async queueTransfer(account: string, to: string, usd: number) {
    if (!(usd > 0)) throw new Error("usd must be positive");
    const sim = await this.simulateTransfer(account, to, usd);
    const u = new URL("/app", this.o.appUrl);
    u.searchParams.set("send_to", to);
    u.searchParams.set("send_usd", String(usd));
    u.searchParams.set("queue", "1");
    return {
      approvalUrl: u.toString(),
      signed: false,
      note:
        "Nothing has been sent. The owner must open this link in their Lifeboat app and approve with their passkey. " +
        `It is then QUEUED (never instant from an assistant): ${sim.outcome === "blocked" ? "but the account is frozen, so it will be refused." : `it waits ${(sim.delaySeconds ?? 86400) / 3600}h and any guardian can veto it.`}`,
      policy: sim,
    };
  }

  /** Builds an owner-approval request for a new trusted contact (active 24h after approval, vetoable). */
  async proposeContact(account: string, contact: string) {
    this.acct(account);
    if (!/^[GC][A-Z2-7]{55}$/.test(contact)) throw new Error("contact must be a G… or C… address");
    const u = new URL("/app", this.o.appUrl);
    u.searchParams.set("contact", contact);
    return {
      approvalUrl: u.toString(),
      signed: false,
      note: "Nothing has changed. The owner must open this link and approve with their passkey; the contact becomes active 24h later and any guardian can veto it.",
    };
  }
}
