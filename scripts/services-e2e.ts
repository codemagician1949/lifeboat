/**
 * End-to-end test of the backend exactly as the web app uses it: no local
 * fee key at all. Every transaction goes through the relayer; the client
 * signs only its own Lifeboat's auth entries.
 *
 *   practice Lifeboat deployed via relayer -> faucet -> instant coffee ->
 *   queued transfer -> indexer sees it -> alert feed -> Copilot explains ->
 *   guardian veto via relayer -> stats count it
 *
 * Run: API_URL=http://localhost:8787 bun run scripts/services-e2e.ts
 */
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { randomBytes } from "node:crypto";
import { Keypair } from "@stellar/stellar-sdk";
import { Chain, GuardianKey, SoftPasskey, LifeboatClient, RadarClient, Relay, Ed25519Key, deployDigest, signConsent, scval as sv, DEFAULT_LIMITS, USD } from "../packages/sdk/src/index.ts";

const API = process.env.API_URL ?? "http://localhost:8787";
const root = fileURLToPath(new URL("../", import.meta.url));
const d = JSON.parse(readFileSync(`${root}deployments/testnet.json`, "utf8"));
const get = async (p: string) => (await fetch(API + p)).json() as Promise<any>;
const post = async (p: string, b: unknown) => {
  const r = await fetch(API + p, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(b) });
  const j = (await r.json()) as any;
  if (!r.ok) throw new Error(`${p}: ${j.error} ${j.detail ?? ""}`);
  return j;
};
let n = 0;
const ok = (msg: string) => console.log(`  ✔ ${++n}. ${msg}`);
function check(c: unknown, msg: string): asserts c {
  if (!c) throw new Error(msg);
}

const chain = new Chain();
const relay = await Relay.connect(API);
console.log(`Backend e2e against ${API} (relayer ${relay.publicKey().slice(0, 8)}…)\n`);

// A brand-new user: fresh passkey and guardian, nothing funded locally.
const passkey = new SoftPasskey(randomBytes(32));
const guardian = new GuardianKey(randomBytes(32));
const freezeSeed = randomBytes(32);
const freezeKey = new Ed25519Key(freezeSeed);
const cfg: sv.Config = {
  owners: [{ passkey: passkey.publicKey }],
  guardians: [guardian.keyHash],
  freezeKey: freezeKey.publicKey,
  vault: d.vault,
  heir: null,
  priceGuard: d.priceGuard,
  limits: { ...DEFAULT_LIMITS, instantCap: 10n * USD, contactCap: 50n * USD },
};
const digest = deployDigest(chain.passphrase, d.factory, cfg);
const dep = await chain.invoke(relay, d.factory, "deploy", [sv.config(cfg), sv.ownerProof({ passkey: passkey.sign(digest) })]);
const id = dep.returnValue as string;
check(/^C/.test(id), "deploy returned no address");
ok(`relayer sponsored the factory deploy: ${id} (${dep.hash.slice(0, 10)}…)`);

const f = await post("/faucet", { account: id });
ok(`practice faucet: ${f.amount} XLM (${f.hash.slice(0, 10)}…)`);

const acct = new LifeboatClient(chain, id, relay);
const owner = { index: 0, passkey };
const price = BigInt((await chain.read(relay.publicKey(), d.priceGuard, "price", [sv.addr(d.assets.XLM)])) as bigint);
const xlmFor = (usd: bigint) => (usd * 10_000_000n * 10_000_000n) / price / 10_000_000n;

const coffee = await acct.transfer(owner, d.assets.XLM, d.people.bob, xlmFor(2n * USD));
ok(`$2 coffee, instant, fee paid by the relayer (${coffee.hash.slice(0, 10)}…)`);

let refused = "";
try {
  await acct.transfer(owner, d.assets.XLM, d.people.robber, xlmFor(15n * USD));
} catch (e) {
  refused = (e as Error).message;
}
check(refused, "a $15 instant transfer should be refused over a $10 cap");
ok(`$15 instant refused by the account's policy`);

const q = await acct.queue(owner, d.assets.XLM, d.people.robber, xlmFor(15n * USD));
const qid = BigInt(q.returnValue as bigint);
ok(`$15 queued as #${qid} (${q.hash.slice(0, 10)}…)`);

// The indexer should see it within a few polls.
let seen = false;
for (let i = 0; i < 20 && !seen; i++) {
  await Bun.sleep(3000);
  seen = (await get(`/history/${id}`)).some((e: any) => e.name === "queued");
}
check(seen, "indexer did not see the queued event");
ok("indexer recorded the queued event");

const alerts = await get(`/alerts/${id}`);
check(alerts.some((a: any) => a.kind === "queued"), "no alert for the queued transfer");
ok(`alert feed: "${alerts.find((a: any) => a.kind === "queued").title}"`);

const cp = await post("/copilot/explain", { account: id, transferId: qid.toString(), lang: "en", context: { newDevice: true } });
check(typeof cp.score === "number" && cp.reasons.length > 0, "copilot returned no score");
ok(`Copilot: risk ${cp.score}/100 (${cp.level}), "${cp.headline}" [${cp.source}]`);
const cpYo = await post("/copilot/explain", { account: id, transferId: qid.toString(), lang: "yo" });
ok(`Copilot in Yoruba: "${cpYo.headline}"`);

const v = await acct.veto(guardian, qid);
check((await acct.getTransfer(qid)).status[0] === "Vetoed", "veto did not stick");
ok(`guardian veto via relayer, ML-DSA-65 (${v.hash.slice(0, 10)}…)`);

// The relayer must refuse anything that isn't a Lifeboat call.
const stranger = Keypair.random().publicKey();
const r = await fetch(`${API}/relay`, {
  method: "POST",
  headers: { "content-type": "application/json" },
  body: JSON.stringify({ contract: d.assets.XLM, fn: "transfer", args: [sv.addr(stranger).toXDR("base64"), sv.addr(stranger).toXDR("base64"), sv.i128(1n).toXDR("base64")], auth: [] }),
});
check(r.status === 403, `relayer should refuse a non-Lifeboat transfer, got ${r.status}`);
ok("relayer refuses to sponsor a non-Lifeboat call (403)");

let stats = await get("/stats");
for (let i = 0; i < 20 && stats.vetoed < 1; i++) {
  await Bun.sleep(3000);
  stats = await get("/stats");
}
check(stats.vetoed >= 1, "stats did not count the veto");
ok(`stats: ${stats.accounts} accounts, ${stats.queued} queued, ${stats.vetoed} vetoed (testnet)`);

// ---- scam radar ------------------------------------------------------------------
const config = await get("/config");
check(config.radar, "API has no scam radar configured");
const radar = new RadarClient(chain, config.radar, relay);
const rep = await radar.report(guardian, id, qid);
ok(`guardian reported the vetoed recipient to the scam radar, ML-DSA-65 (${rep.hash.slice(0, 10)}…)`);
const rs = await get(`/radar/${d.people.robber}`);
check(rs.reporters >= 1, "radar shows no reporter");
ok(`radar: ${rs.reporters} reporter(s), score ${rs.score} bps, flagged=${rs.flagged} (a brand-new account's report weighs ~0: sybil resistance)`);
let dup = "";
try {
  await radar.report(guardian, id, qid);
} catch (e) {
  dup = `${(e as Error).message} ${(e as { detail?: string }).detail ?? ""}`;
}
check(/Error\(Contract, #6\)|"contract":6\b/.test(dup), `a veto must be reportable once, got: ${dup.slice(0, 120)}`);
ok("the same veto can't be reported twice (AlreadyReported)");
const q2 = await acct.queue(owner, d.assets.XLM, d.people.robber, xlmFor(12n * USD));
const cp2 = await post("/copilot/explain", { account: id, transferId: String(q2.returnValue) });
check(cp2.reasons.some((x: any) => x.code.startsWith("scam_radar")), "Copilot didn't mention the radar");
ok(`Copilot now cites the radar: "${cp2.reasons.find((x: any) => x.code.startsWith("scam_radar")).text}"`);

// ---- freeze-only key opt-in (chat /freeze, Copilot auto-freeze) ----------------------
const wrong = await post("/freezekey/optin", { account: id, seed: randomBytes(32).toString("hex") });
check(wrong.error, "a key that isn't the account's freeze key must be refused");
const opt = await post("/freezekey/optin", { account: id, seed: freezeSeed.toString("hex"), copilot: true });
check(opt.chatFreeze && opt.copilotAutoFreeze, "freeze-key opt-in failed");
ok("freeze-only key opt-in: a wrong key is refused, the real one accepted");
const rawPost = (p: string, b: unknown) => fetch(`${API}${p}`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(b) });
check((await rawPost("/freezekey/link", { account: id, seed: randomBytes(32).toString("hex") })).status === 400, "a link code without the freeze-only key must be refused");
const lk = await post("/freezekey/link", { account: id, seed: freezeSeed.toString("hex") });
check(/^[A-Za-z0-9_-]{20}$/.test(lk.code) && lk.whatsapp === `LINK ${lk.code}`, "no link code");
ok("chat /freeze link: needs the freeze-only key; returns a one-time code (watching alone can't freeze)");

// ---- keeper opt-in needs the owner's signed consent ---------------------------------
const fk = new Ed25519Key(freezeSeed);
check((await rawPost("/keeper/optin", { account: id })).status === 403, "keeper opt-in without consent must be refused");
check((await rawPost("/keeper/optin", signConsent(new Ed25519Key(randomBytes(32)), id, "keeper:on"))).status === 403, "keeper opt-in signed by a stranger must be refused");
const c1 = signConsent(fk, id, "keeper:on");
check((await post("/keeper/optin", c1)).autoExecute === true, "keeper opt-in with consent failed");
check((await rawPost("/keeper/optin", c1)).status === 403, "a replayed consent must be refused");
check((await post("/keeper/optout", signConsent(fk, id, "keeper:off"))).autoExecute === false, "keeper opt-out failed");
ok("keeper auto-execute: a stranger or a replay is refused; the owner's signed consent switches it");

// ---- web push ----------------------------------------------------------------------
const pk = await get("/push/key");
check(typeof pk.publicKey === "string" && pk.publicKey.length > 80, "no VAPID key");
await post("/push/subscribe", { account: id, role: "guardian", subscription: { endpoint: "https://push.example.invalid/x", keys: { p256dh: "BPx", auth: "ax" } } });
ok(`web push: VAPID key published, subscription stored`);

// ---- decoy activity ------------------------------------------------------------------
const decoySeed = randomBytes(32);
const decoyOwner = new Ed25519Key(decoySeed);
const dcfg: sv.Config = { ...cfg, owners: [{ ed25519: decoyOwner.publicKey }], freezeKey: null, guardians: [new GuardianKey(randomBytes(32)).keyHash], vault: Keypair.random().publicKey(), limits: { ...DEFAULT_LIMITS, instantCap: 25n * USD, contactCap: 25n * USD } };
const ddep = await chain.invoke(relay, d.factory, "deploy", [sv.config(dcfg), sv.ownerProof({ ed25519: decoyOwner.sign(deployDigest(chain.passphrase, d.factory, dcfg)) })]);
const decoy = ddep.returnValue as string;
await post("/faucet", { account: decoy, amount: 60 });
const badDecoy = await fetch(`${API}/decoy/optin`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ account: decoy, seed: randomBytes(32).toString("hex") }) });
check(badDecoy.status >= 400, "decoy opt-in with a wrong key must fail");
await post("/decoy/optin", { account: decoy, seed: decoySeed.toString("hex") });
const tick = await post("/decoy/tick", { account: decoy });
check(tick.hashes.length >= 2, "decoy round made no transactions");
ok(`decoy activity: a top-up from an unrelated source + ${tick.hashes.length - 1} small spend(s)`);
let lived = false;
for (let i = 0; i < 25 && !lived; i++) {
  await Bun.sleep(3000);
  const h = await get(`/history/${decoy}`);
  lived = h.some((e: any) => e.name === "transfer_in") && h.some((e: any) => e.name === "transfer_out");
}
check(lived, "indexer did not record the decoy's transfers");
ok("indexer shows the decoy's everyday history (transfer_in / transfer_out)");

console.log(`\nPASS: ${n} backend checks`);
