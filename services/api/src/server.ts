/**
 * Lifeboat backend: one process (one Railway service) running the relayer,
 * indexer, alerts, keeper and Copilot.
 *
 *   GET  /health                      liveness + what is enabled
 *   GET  /config                      network, contract ids, relayer key
 *   GET  /relay/info  POST /relay     fee sponsorship (no user keys)
 *   POST /faucet                      practice mode top-up (testnet only)
 *   POST /vault                       deploy a user's own two-key vault (fee only)
 *   POST /track                       follow a Lifeboat in the indexer
 *   GET  /status/:a /pending/:a /spent/:a           live reads
 *   GET  /history/:a /alerts/:a /stats              indexed
 *   POST /copilot/explain             risk score + explanation for a queued transfer
 *   POST /copilot/assess              same, for given facts (practice / eval)
 *   POST /keeper/optin /keeper/optout auto-execute matured transfers
 *   GET  /radar/:address              shared scam-radar score (advisory)
 *   POST /freezekey/optin|optout      opt-in freeze-only key for /freeze and Copilot auto-freeze
 *   GET  /push/key  POST /push/subscribe|unsubscribe   Web Push (VAPID)
 *   GET  /policy/:account  POST /simulate               policy view; "instant or waits?"
 *   GET  /fx                          USD→NGN display rate (median of 2 public sources, 1h cache)
 *   GET|POST /whatsapp/webhook        WhatsApp Cloud API inbound (WATCH / STOP / FREEZE)
 *
 * Env: PORT, RELAYER_SECRET (testnet S... key; generated if absent), APP_URL,
 * TELEGRAM_BOT_TOKEN, WHATSAPP_TOKEN + WHATSAPP_PHONE_ID (+ WHATSAPP_APP_SECRET,
 * WHATSAPP_VERIFY_TOKEN), VAPID_PUBLIC_KEY + VAPID_PRIVATE_KEY (generated and
 * kept in the DB if absent), ANTHROPIC_API_KEY, COPILOT_AUTOFREEZE_AT (85),
 * NGN_PER_USD (display fallback before the first live FX read), INDEXER_DB. All optional.
 */
import { readFileSync, existsSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { Keypair } from "@stellar/stellar-sdk";
import { Chain, LifeboatClient, RadarClient, TESTNET, checkConsent, predictTransfer, scval as sv, type RawLimits } from "@lifeboat/sdk";
import { Relayer, RelayError, RateLimiter, type Deployments } from "@lifeboat/relayer";
import { Indexer } from "@lifeboat/indexer";
import { Alerts, describe, ALERT_EVENTS } from "@lifeboat/alerts";
import { Keeper } from "@lifeboat/keeper";
import { generateVAPIDKeys } from "web-push";
import { FreezeKeys } from "./freeze-keys.ts";
import { Fx } from "./fx.ts";
import { explain, type Lang, type TransferFacts } from "@lifeboat/copilot";

const root = fileURLToPath(new URL("../../../", import.meta.url));
const deployFile = process.env.DEPLOYMENTS_FILE ?? `${root}deployments/testnet.json`;
if (!existsSync(deployFile)) throw new Error(`no deployments at ${deployFile}: run bun run deploy`);
const d = JSON.parse(readFileSync(deployFile, "utf8")) as Deployments & { people: Record<string, string> };

const chain = new Chain(process.env.LIFEBOAT_RPC ?? TESTNET.rpcUrl, process.env.LIFEBOAT_PASSPHRASE ?? TESTNET.passphrase);
const key = process.env.RELAYER_SECRET ? Keypair.fromSecret(process.env.RELAYER_SECRET) : Keypair.random();
const APP_URL = process.env.APP_URL ?? "http://localhost:5173";

const relayer = new Relayer(chain, key, d);
const fx = new Fx();
const indexer = new Indexer(chain);
indexer.tokens = Object.values(d.assets);
indexer.track(d.factory, "factory");
indexer.track(d.account, "account");
indexer.track(d.decoy, "account");
indexer.track(d.vault, "vault");
if (d.radar) indexer.track(d.radar, "radar");
const radar = d.radar ? new RadarClient(chain, d.radar, key) : null;
const radarScore = (who: string) => (radar ? radar.score(who).catch(() => null) : Promise.resolve(null));
relayer.onAccount.add((id) => indexer.track(id, "account"));

const copilotFor = async (account: string, transferId: bigint, lang: Lang = "en", ctx: Partial<TransferFacts> = {}) => {
  const a = new LifeboatClient(chain, account, key);
  const t = await a.getTransfer(transferId);
  if (!t) throw new RelayError(404, "no such transfer");
  const [status, bal, rs] = await Promise.all([
    a.status(),
    chain.read(key.publicKey(), t.asset, "balance", [sv.addr(account)]).catch(() => 0n) as Promise<bigint>,
    radarScore(t.to),
  ]);
  const balUsd = (await chain.read(key.publicKey(), d.priceGuard, "usd_value", [sv.addr(t.asset), sv.i128(BigInt(bal))]).catch(() => null)) as bigint | null;
  const hist = indexer.history(account, 500);
  const known = [...new Set(hist.filter((e) => e.name === "executed").map((e) => String((e.data as Record<string, string>).to)))];
  const past = hist
    .filter((e) => e.name === "queued" && String(e.topics[1]) !== String(transferId))
    .map((e) => Number((e.data as Record<string, string>).usd ?? 0) / 1e7)
    .filter((x) => x > 0);
  const lastProposal = hist.find((e) => e.name === "admin_proposed");
  const hoursSince = (iso?: string) => (iso ? (Date.now() - Date.parse(iso)) / 3600_000 : null);
  const freezeAt = Number(status.freeze_changed_at ?? 0);
  const facts: TransferFacts = {
    amountUsd: t.usd == null ? null : Number(t.usd) / 1e7,
    balanceUsd: balUsd == null ? null : Number(balUsd) / 1e7,
    recipient: t.to,
    knownRecipients: known,
    pastAmountsUsd: past,
    localHour: Number(new Intl.DateTimeFormat("en-GB", { hour: "numeric", hour12: false, timeZone: "Africa/Lagos" }).format(new Date(Number(t.created_at) * 1000))),
    hoursSinceFreeze: freezeAt ? (Date.now() / 1000 - freezeAt) / 3600 : null,
    hoursSinceAdminProposal: hoursSince(lastProposal?.at),
    scamRadarFlagged: rs?.flagged ?? false,
    scamRadarReports: rs?.established ?? 0,
    scamRadarWeakReports: rs && !rs.flagged ? rs.reporters : 0,
    scamRadarAppeal: rs?.appeal,
    ...ctx,
  };
  return { transfer: t, facts, radar: rs, ...(await explain(facts, lang)) };
};

const freezeKeys = new FreezeKeys(indexer.db, chain, key);
indexer.db.exec("CREATE TABLE IF NOT EXISTS consent_seen (account TEXT PRIMARY KEY, at INTEGER)");
const lastConsentAt = (a: string) => (indexer.db.query("SELECT at FROM consent_seen WHERE account = ?").get(a) as { at: number } | null)?.at ?? 0;
const setLastConsentAt = (a: string, at: number) => indexer.db.query("INSERT INTO consent_seen (account, at) VALUES (?, ?) ON CONFLICT(account) DO UPDATE SET at = excluded.at").run(a, at);
const decoyTicks = new RateLimiter(3, 3600_000);
const AUTOFREEZE_AT = Number(process.env.COPILOT_AUTOFREEZE_AT ?? 85);

/** VAPID keys: from env, else generated once and kept in the database. */
function vapidKeys() {
  if (process.env.VAPID_PUBLIC_KEY && process.env.VAPID_PRIVATE_KEY) return { publicKey: process.env.VAPID_PUBLIC_KEY, privateKey: process.env.VAPID_PRIVATE_KEY };
  const row = indexer.db.query("SELECT v FROM meta WHERE k = 'vapid'").get() as { v: string } | null;
  if (row) return JSON.parse(row.v) as { publicKey: string; privateKey: string };
  const k = generateVAPIDKeys();
  indexer.db.query("INSERT INTO meta (k, v) VALUES ('vapid', ?)").run(JSON.stringify(k));
  return k;
}

const alerts = new Alerts(indexer.db, {
  appUrl: APP_URL,
  telegramToken: process.env.TELEGRAM_BOT_TOKEN,
  whatsapp:
    process.env.WHATSAPP_TOKEN && process.env.WHATSAPP_PHONE_ID
      ? {
          token: process.env.WHATSAPP_TOKEN,
          phoneId: process.env.WHATSAPP_PHONE_ID,
          appSecret: process.env.WHATSAPP_APP_SECRET,
          verifyToken: process.env.WHATSAPP_VERIFY_TOKEN,
          apiBase: process.env.WHATSAPP_API_BASE,
        }
      : undefined,
  vapid: { ...vapidKeys(), subject: process.env.VAPID_SUBJECT ?? "https://github.com/codemagician1949/lifeboat" },
  freezer: (a) => freezeKeys.freeze(a),
  canFreeze: (a) => freezeKeys.has(a),
  redeemLink: (code) => freezeKeys.redeem(code),
  extra: async (e) => {
    if (e.name !== "queued") return undefined;
    const x = await copilotFor(e.contract, BigInt(e.topics[1] as string));
    // Opt-in: the Copilot may freeze (never move) when the risk is very high.
    if (x.score >= AUTOFREEZE_AT && freezeKeys.copilot(e.contract)) {
      const h = await freezeKeys.freeze(e.contract).catch(() => null);
      if (h) return `Copilot: risk ${x.score}/100. ${x.headline} The Copilot froze the account (owner opted in).`;
    }
    return `Copilot: risk ${x.score}/100. ${x.headline}`;
  },
});
indexer.onEvent((e) => void alerts.onEvent(e));
const keeper = new Keeper(chain, key, indexer.db, () => indexer.contracts());
keeper.xlm = d.assets.XLM!;

// ---- HTTP ---------------------------------------------------------------------------------

const CORS = {
  "access-control-allow-origin": process.env.CORS_ORIGIN ?? "*",
  "access-control-allow-methods": "GET, POST, OPTIONS",
  "access-control-allow-headers": "content-type",
};
const replacer = (_k: string, v: unknown) => (typeof v === "bigint" ? v.toString() : v instanceof Uint8Array ? Buffer.from(v).toString("hex") : v);
const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body, replacer), { status, headers: { "content-type": "application/json", ...CORS } });
const isAccount = (s: string | undefined): s is string => !!s && /^C[A-Z2-7]{55}$/.test(s);


/** Policy view and "instant or waits?" for the app, the MCP server and wallets using the SDK. */
async function policyOf(account: string) {
  const cfg = (await new LifeboatClient(chain, account, key).config()) as { limits: RawLimits; guardians: unknown[]; vault: string; heir?: string | null; freeze_key?: unknown; owners: unknown[] };
  return { limits: cfg.limits, guardians: cfg.guardians.length, owners: cfg.owners.length, vault: cfg.vault, heir: cfg.heir ?? null, freezeKey: cfg.freeze_key != null };
}
async function simulate(account: string, to: string, asset: string, amount: bigint) {
  const a = new LifeboatClient(chain, account, key);
  const [p, status, contact, usdV] = await Promise.all([
    policyOf(account),
    a.status(),
    a.isContact(to).catch(() => false),
    chain.read(key.publicKey(), d.priceGuard, "usd_value", [sv.addr(asset), sv.i128(amount)]).catch(() => null) as Promise<bigint | null | undefined>,
  ]);
  const amountUsd = usdV == null ? null : BigInt(usdV);
  const pred = predictTransfer({
    limits: p.limits,
    amountUsd,
    instantLeft: BigInt(status.instant_left),
    contactLeft: BigInt(status.contact_left),
    activeContact: Boolean(contact),
    frozen: status.frozen,
    guardianCount: p.guardians,
  });
  return { ...pred, amountUsd: amountUsd == null ? null : Number(amountUsd) / 1e7, activeContact: Boolean(contact) };
}

async function route(req: Request, ip: string): Promise<Response> {
  const url = new URL(req.url);
  const [, head, arg] = url.pathname.split("/");
  if (req.method === "OPTIONS") return new Response(null, { headers: CORS });
  // WhatsApp webhooks need the exact raw body for the signature check.
  if (head === "whatsapp" && arg === "webhook") {
    if (req.method === "GET") {
      const c = alerts.waVerify(url.searchParams);
      return c ? new Response(c) : new Response("forbidden", { status: 403 });
    }
    if (req.method === "POST") return new Response(null, { status: await alerts.waWebhook(await req.text(), req.headers.get("x-hub-signature-256")) });
  }
  const body = req.method === "POST" ? ((await req.json().catch(() => ({}))) as Record<string, any>) : {};

  switch (`${req.method} /${head}`) {
    case "GET /":
    case "GET /health":
      return json({ ok: true, service: "lifeboat-api", network: "testnet", relayer: key.publicKey(), telegram: alerts.telegram, whatsapp: alerts.whatsapp, push: Boolean(alerts.push), copilot: process.env.ANTHROPIC_API_KEY ? "claude" : "rules" });
    case "GET /config":
      return json({
        network: "testnet",
        rpcUrl: chain.rpcUrl,
        passphrase: chain.passphrase,
        relayer: key.publicKey(),
        factory: d.factory,
        vault: d.vault,
        priceGuard: d.priceGuard,
        assets: d.assets,
        demo: { account: d.account, decoy: d.decoy },
        people: d.people,
        accountWasm: d.wasm.lifeboat_account,
        radar: d.radar ?? null,
        telegramBot: process.env.TELEGRAM_BOT_NAME ?? null,
      });
    case "GET /relay":
      return json({ publicKey: key.publicKey() });
    case "POST /relay": {
      const out = await relayer.relay(body as any, ip);
      // Who created this Lifeboat: "visitor" only when the web app says so; anything else is ours.
      if (out.account) indexer.setSource(out.account, body.source === "visitor" ? "visitor" : body.source === "team" ? "team" : "script");
      return json(out);
    }
    case "POST /faucet":
      if (!isAccount(body.account)) return json({ error: "account required" }, 400);
      return json(await relayer.faucet(body.account, ip, body.amount ? BigInt(Math.floor(Number(body.amount))) : 250n));
    case "POST /vault":
      if (typeof body.config !== "string") return json({ error: "config required" }, 400);
      {
        const v = await relayer.deployVault(body.config, ip);
        indexer.track(v.id, "vault");
        return json(v);
      }
    case "POST /track":
      if (!isAccount(body.account) || (await relayer.kind(body.account)) !== "account") return json({ error: "not a Lifeboat account" }, 400);
      indexer.track(body.account, "account");
      return json({ ok: true });
    case "GET /status":
      if (!isAccount(arg)) break;
      return json(await new LifeboatClient(chain, arg, key).status());
    case "GET /pending":
      if (!isAccount(arg)) break;
      return json(await new LifeboatClient(chain, arg, key).pending());
    case "GET /spent":
      if (!isAccount(arg)) break;
      return json(await chain.read(key.publicKey(), arg, "spent_24h"));
    case "GET /history":
      if (!isAccount(arg)) break;
      return json(indexer.history(arg, Number(url.searchParams.get("limit") ?? 100)));
    case "GET /alerts":
      if (!isAccount(arg)) break;
      return json(indexer.history(arg, 100).filter((e) => ALERT_EVENTS.has(e.name)).map((e) => describe(e, APP_URL)));
    case "POST /freezekey":
      if (!isAccount(body.account) || typeof body.seed !== "string") return json({ error: "account and seed required" }, 400);
      if (arg === "optin") return json(await freezeKeys.optIn(body.account, body.seed, Boolean(body.copilot)).catch((e) => ({ error: e.message })));
      if (arg === "optout") {
        const r = await freezeKeys.optOut(body.account, body.seed).catch((e) => ({ error: e.message }));
        if (!("error" in r)) alerts.unlinkAll(body.account);
        return json(r);
      }
      if (arg === "link") {
        const r = await freezeKeys.link(body.account, body.seed).catch((e) => ({ error: e.message as string }));
        if ("error" in r) return json(r, 400);
        const bot = process.env.TELEGRAM_BOT_NAME;
        return json({ ...r, telegram: bot ? `https://t.me/${bot}?start=link_${r.code}` : null, whatsapp: `LINK ${r.code}` });
      }
      break;
    case "GET /freezekey":
      if (!isAccount(arg)) break;
      return json(freezeKeys.state(arg));
    case "GET /push":
      return json({ publicKey: alerts.push });
    case "POST /push":
      if (arg === "subscribe") {
        if (!isAccount(body.account)) return json({ error: "account required" }, 400);
        alerts.subscribePush(body.account, body.role === "guardian" ? "guardian" : "owner", body.subscription);
        return json({ ok: true });
      }
      if (arg === "unsubscribe" && typeof body.endpoint === "string") {
        alerts.unsubscribePush(body.endpoint);
        return json({ ok: true });
      }
      break;
    case "GET /radar":
      if (!arg || !/^[GCM][A-Z2-7]{55,}$/.test(arg)) break;
      return json((await radarScore(arg)) ?? { score: 0, flagged: false, reporters: 0, established: 0 });
    case "GET /policy":
      if (!isAccount(arg)) break;
      return json(await policyOf(arg));
    case "POST /simulate": {
      if (!isAccount(body.account) || typeof body.to !== "string" || !/^[GCM][A-Z2-7]{55,}$/.test(body.to)) return json({ error: "account and to required" }, 400);
      const asset: string = typeof body.asset === "string" ? (d.assets[body.asset] ?? body.asset) : d.assets.XLM!;
      let amount: bigint;
      if (body.amount != null) amount = BigInt(String(body.amount));
      else if (body.usd != null) {
        const price = (await chain.read(key.publicKey(), d.priceGuard, "price", [sv.addr(asset)]).catch(() => null)) as bigint | null;
        if (!price) return json({ error: "no trusted price for that asset; give amount in token units" }, 400);
        amount = (BigInt(Math.round(Number(body.usd) * 1e7)) * 10_000_000n) / BigInt(price);
      } else return json({ error: "amount (token units) or usd required" }, 400);
      if (amount <= 0n) return json({ error: "amount must be positive" }, 400);
      const to = body.to.startsWith("M") ? (await import("@stellar/stellar-sdk")).MuxedAccount.fromAddress(body.to, "0").baseAccount().accountId() : body.to;
      return json({ asset, amount: amount.toString(), ...(await simulate(body.account, to, asset, amount)) });
    }
    case "GET /stats":
      return json(indexer.stats());
    case "GET /fx":
      return json(await fx.quote());
    case "POST /copilot": {
      if (arg === "explain") {
        if (!isAccount(body.account) || body.transferId == null) return json({ error: "account and transferId required" }, 400);
        return json(await copilotFor(body.account, BigInt(body.transferId), body.lang, body.context ?? {}));
      }
      if (arg === "assess") return json(await explain(body.facts as TransferFacts, body.lang));
      break;
    }
    case "GET /keeper":
      if (!isAccount(arg)) break;
      return json({ autoExecute: keeper.optedIn(arg), decoyActivity: keeper.decoyOptedIn(arg) });
    case "POST /decoy":
      if (!isAccount(body.account)) return json({ error: "account required" }, 400);
      if (arg === "optin") {
        await keeper.decoyOptIn(body.account, String(body.seed ?? ""));
        indexer.track(body.account, "account");
        return json({ ok: true, decoyActivity: true });
      }
      if (arg === "optout") {
        if (!keeper.decoyOptedIn(body.account)) return json({ ok: true, decoyActivity: false });
        await keeper.decoyOptIn(body.account, String(body.seed ?? "")); // proof of possession
        keeper.decoyOptOut(body.account);
        return json({ ok: true, decoyActivity: false });
      }
      if (arg === "tick") {
        // One round now (practice mode); rate-limited like the faucet.
        if (!keeper.decoyOptedIn(body.account)) return json({ error: "not opted in" }, 400);
        if (!decoyTicks.allow(body.account)) return json({ error: "rate limit" }, 429);
        return json({ hashes: await keeper.decoyTick(body.account) });
      }
      break;
    case "POST /keeper": {
      // Owner consent, signed by the device's freeze-only key (the key never
      // leaves the phone). Stops a stranger switching someone's preference.
      if (!isAccount(body.account)) return json({ error: "account required" }, 400);
      if (arg !== "optin" && arg !== "optout") break;
      const action = arg === "optin" ? "keeper:on" : "keeper:off";
      const consent = { account: body.account, action: String(body.action ?? ""), at: Number(body.at), sig: String(body.sig ?? "") };
      const cfg = (await new LifeboatClient(chain, body.account, key).config().catch(() => null)) as { freeze_key?: Uint8Array | null } | null;
      if (!cfg) return json({ error: "not a Lifeboat account" }, 400);
      const why = checkConsent(consent, action, cfg.freeze_key ? new Uint8Array(cfg.freeze_key) : null, Date.now(), lastConsentAt(body.account));
      if (why) return json({ error: `owner consent refused: ${why}` }, 403);
      setLastConsentAt(body.account, consent.at);
      if (arg === "optin") keeper.optIn(body.account);
      else keeper.optOut(body.account);
      return json({ ok: true, autoExecute: keeper.optedIn(body.account) });
    }
  }
  return json({ error: "not found" }, 404);
}

await relayer.ensureFunded().catch((e) => console.error("relayer funding:", e.message));
// Also every 10 minutes, so a long-running server never runs dry between restarts (the faucet checks before each payout too).
setInterval(() => relayer.ensureFunded().catch((e) => console.error("relayer funding:", e.message)), 10 * 60 * 1000);
indexer.run();
alerts.run();
keeper.run();

const server = Bun.serve({
  port: Number(process.env.PORT ?? 8787),
  async fetch(req, srv) {
    const ip = req.headers.get("x-forwarded-for")?.split(",")[0]?.trim() ?? srv.requestIP(req)?.address ?? "?";
    try {
      return await route(req, ip);
    } catch (e) {
      if (e instanceof RelayError) return json({ error: e.message, detail: e.detail }, e.status);
      console.error(e);
      return json({ error: (e as Error).message }, 500);
    }
  },
});
console.log(`lifeboat-api on :${server.port}  relayer ${key.publicKey()}  copilot=${process.env.ANTHROPIC_API_KEY ? "claude" : "rules"}  telegram=${alerts.telegram}  whatsapp=${alerts.whatsapp}  push=on`);
