/**
 * Live testnet check of the "Protected mode" sample (bun run example:protected):
 *   1. an ordinary wallet sends 1 XLM: final at once;
 *   2. the same key upgrades to Protected mode (factory deploy, config checked);
 *   3. a small send is still instant;
 *   4. a big send waits in the queue;
 *   5. a guardian vetoes it with ML-DSA-65 and the money never leaves.
 */
import { randomBytes } from "node:crypto";
import { Keypair } from "@stellar/stellar-sdk";
import { Chain, GuardianKey, USD, scval as sv } from "@lifeboat/sdk";
import d from "../../deployments/testnet.json" with { type: "json" };
import { Wallet as PlainWallet } from "./plain-wallet.ts";
import { Wallet as ProtectedWallet } from "./protected-wallet.ts";

const chain = new Chain();
const XLM = d.assets.XLM;
let n = 0;
const ok = (m: string) => console.log(`  ✔ ${++n}. ${m}`);
function check(c: unknown, m: string): asserts c {
  if (!c) throw new Error(m);
}

console.log("Protected-mode sample wallet on testnet\n");
const key = Keypair.random();
const friend = Keypair.random().publicKey();
await chain.fund(key.publicKey());
await chain.fund(friend);

const plain = new PlainWallet(chain, key, XLM);
const p1 = await plain.send(friend, 1_0000000n);
check(p1.startsWith("sent"), p1);
ok(`plain wallet: 1 XLM sent, final at once (${p1.slice(5, 15)}…)`);

const guardian = new GuardianKey(randomBytes(32));
const wallet = await ProtectedWallet.upgrade(chain, key, XLM, { factory: d.factory, priceGuard: d.priceGuard, guardians: [guardian.keyHash], vault: d.vault, limits: { instantCap: 10n * USD, contactCap: 50n * USD } });
const onChain = (await wallet.lifeboat.client.config()) as { vault: string };
check(onChain.vault === d.vault, "deployed config doesn't match what the owner signed");
await plain.send(wallet.address, 300_0000000n); // move savings in
ok(`same key upgraded to Protected mode: ${wallet.address} (config checked, 300 XLM moved in)`);

const price = Number((await chain.read(key.publicKey(), d.priceGuard, "price", [sv.addr(XLM)])) as bigint) / 1e7;
const xlmFor = (usd: number) => BigInt(Math.round((usd / price) * 1e7));
const instantCapUsd = Number(wallet.lifeboat.config.limits.instantCap / USD);

const small = await wallet.send(friend, xlmFor(2));
check(small.startsWith("sent"), small);
ok(`$2 send: instant (${small.slice(5, 15)}…)`);

const bigUsd = instantCapUsd + 5;
const before = await wallet.balance();
const big = await wallet.send(friend, xlmFor(bigUsd));
check(big.startsWith("waiting"), big);
ok(`$${bigUsd} send: ${big}`);

const id = (await wallet.lifeboat.client.pending())[0]!.id;
await wallet.lifeboat.client.veto(guardian, BigInt(id));
const after = await wallet.balance();
check(after === before, "vetoed money moved");
check((await wallet.lifeboat.client.pending()).length === 0, "still pending after veto");
ok("guardian vetoed it (ML-DSA-65); the balance never moved");

console.log(`\nPASS: ${n} checks`);
