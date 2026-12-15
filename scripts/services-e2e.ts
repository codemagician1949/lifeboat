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
import { Chain, GuardianKey, SoftPasskey, LifeboatClient, Relay, deployDigest, scval as sv, DEFAULT_LIMITS, USD } from "../packages/sdk/src/index.ts";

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
const cfg: sv.Config = {
  owners: [{ passkey: passkey.publicKey }],
  guardians: [guardian.keyHash],
  freezeKey: null,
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

await Bun.sleep(8000);
const stats = await get("/stats");
check(stats.vetoed >= 1, "stats did not count the veto");
ok(`stats: ${stats.accounts} accounts, ${stats.queued} queued, ${stats.vetoed} vetoed (testnet)`);

console.log(`\nPASS: ${n} backend checks`);
