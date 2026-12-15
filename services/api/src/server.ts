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
 *
 * Env: PORT, RELAYER_SECRET (testnet S... key; generated if absent), APP_URL,
 * TELEGRAM_BOT_TOKEN (optional), ANTHROPIC_API_KEY (optional), INDEXER_DB.
 */
import { readFileSync, existsSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { Keypair } from "@stellar/stellar-sdk";
import { Chain, LifeboatClient, TESTNET, scval as sv } from "@lifeboat/sdk";
import { Relayer, RelayError, type Deployments } from "@lifeboat/relayer";
import { Indexer } from "@lifeboat/indexer";
import { Alerts, describe, ALERT_EVENTS } from "@lifeboat/alerts";
import { Keeper } from "@lifeboat/keeper";
import { explain, type Lang, type TransferFacts } from "@lifeboat/copilot";

const root = fileURLToPath(new URL("../../../", import.meta.url));
const deployFile = process.env.DEPLOYMENTS_FILE ?? `${root}deployments/testnet.json`;
if (!existsSync(deployFile)) throw new Error(`no deployments at ${deployFile}: run bun run deploy`);
const d = JSON.parse(readFileSync(deployFile, "utf8")) as Deployments & { people: Record<string, string> };

const chain = new Chain(process.env.LIFEBOAT_RPC ?? TESTNET.rpcUrl, process.env.LIFEBOAT_PASSPHRASE ?? TESTNET.passphrase);
const key = process.env.RELAYER_SECRET ? Keypair.fromSecret(process.env.RELAYER_SECRET) : Keypair.random();
const APP_URL = process.env.APP_URL ?? "http://localhost:5173";

const relayer = new Relayer(chain, key, d);
const indexer = new Indexer(chain);
indexer.track(d.factory, "factory");
indexer.track(d.account, "account");
indexer.track(d.decoy, "account");
indexer.track(d.vault, "vault");
relayer.onAccount.add((id) => indexer.track(id, "account"));

const copilotFor = async (account: string, transferId: bigint, lang: Lang = "en", ctx: Partial<TransferFacts> = {}) => {
  const a = new LifeboatClient(chain, account, key);
  const t = await a.getTransfer(transferId);
  if (!t) throw new RelayError(404, "no such transfer");
  const [status, bal] = await Promise.all([
    a.status(),
    chain.read(key.publicKey(), t.asset, "balance", [sv.addr(account)]).catch(() => 0n) as Promise<bigint>,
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
    ...ctx,
  };
  return { transfer: t, facts, ...(await explain(facts, lang)) };
};

const alerts = new Alerts(indexer.db, APP_URL, process.env.TELEGRAM_BOT_TOKEN, async (e) => {
  if (e.name !== "queued") return undefined;
  const x = await copilotFor(e.contract, BigInt(e.topics[1] as string));
  return `Copilot: risk ${x.score}/100. ${x.headline}`;
});
indexer.onEvent((e) => void alerts.onEvent(e));
const keeper = new Keeper(chain, key, indexer.db, () => indexer.contracts());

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

async function route(req: Request, ip: string): Promise<Response> {
  const url = new URL(req.url);
  const [, head, arg] = url.pathname.split("/");
  if (req.method === "OPTIONS") return new Response(null, { headers: CORS });
  const body = req.method === "POST" ? ((await req.json().catch(() => ({}))) as Record<string, any>) : {};

  switch (`${req.method} /${head}`) {
    case "GET /":
    case "GET /health":
      return json({ ok: true, service: "lifeboat-api", network: "testnet", relayer: key.publicKey(), telegram: alerts.telegram, copilot: process.env.ANTHROPIC_API_KEY ? "claude" : "rules" });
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
        telegramBot: process.env.TELEGRAM_BOT_NAME ?? null,
      });
    case "GET /relay":
      return json({ publicKey: key.publicKey() });
    case "POST /relay":
      return json(await relayer.relay(body as any, ip));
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
    case "GET /stats":
      return json(indexer.stats());
    case "POST /copilot": {
      if (arg === "explain") {
        if (!isAccount(body.account) || body.transferId == null) return json({ error: "account and transferId required" }, 400);
        return json(await copilotFor(body.account, BigInt(body.transferId), body.lang, body.context ?? {}));
      }
      if (arg === "assess") return json(await explain(body.facts as TransferFacts, body.lang));
      break;
    }
    case "POST /keeper":
      if (!isAccount(body.account)) return json({ error: "account required" }, 400);
      if (arg === "optin") keeper.optIn(body.account);
      else if (arg === "optout") keeper.optOut(body.account);
      else break;
      return json({ ok: true, autoExecute: keeper.optedIn(body.account) });
  }
  return json({ error: "not found" }, 404);
}

await relayer.ensureFunded().catch((e) => console.error("relayer funding:", e.message));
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
console.log(`lifeboat-api on :${server.port}  relayer ${key.publicKey()}  copilot=${process.env.ANTHROPIC_API_KEY ? "claude" : "rules"}  telegram=${alerts.telegram}`);
