/**
 * Anonymous radar proofs are made in the guardian's browser. This checks
 * that in real Chrome, then has the deployed radar verify the result.
 *
 *   bun run web            # Vite dev server (another terminal)
 *   bun run zk:browser     # WEB_DEV_URL defaults to http://localhost:5173
 *
 * 1. Chrome loads the SDK from the dev server and builds a Semaphore v4
 *    proof for a fresh identity in a 3-member group (snarkjs + the official
 *    proving key, fetched by the browser).
 * 2. The testnet radar's `verify_anon` accepts it for that target and
 *    rejects it for another address.
 */
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { chromium } from "playwright-core";
import { Keypair } from "@stellar/stellar-sdk";
import { Chain, scval as sv } from "../packages/sdk/src/index.ts";

const root = fileURLToPath(new URL("../", import.meta.url));
const d = JSON.parse(readFileSync(`${root}deployments/testnet.json`, "utf8"));
const WEB = process.env.WEB_DEV_URL ?? "http://localhost:5173";
const TARGET = Keypair.random().publicKey();
const OTHER = Keypair.random().publicKey();
const sdkUrl = `${WEB}/@fs${encodeURI(`${root}packages/sdk/src/radar-zk.ts`)}`;

const browser = await chromium.launch({ channel: "chrome", headless: !process.env.HEADED });
const page = await browser.newPage();
await page.goto(WEB);
const t0 = Date.now();
const p = await page.evaluate(
  async ({ url, target }) => {
    const m = await import(/* @vite-ignore */ url);
    const secret = `browser-${crypto.randomUUID()}`;
    const me = await m.identityCommitment(secret);
    const started = performance.now();
    const proof = await m.proveAnonReport(secret, [11n, me, 22n], target);
    return { ...proof, ms: Math.round(performance.now() - started), ua: navigator.userAgent };
  },
  { url: sdkUrl, target: TARGET },
);
await browser.close();
console.log(`✔ Chrome built the proof in ${p.ms} ms (depth ${p.depth}, ${Date.now() - t0} ms including the proving-key download)`);

const chain = new Chain();
const src = d.deployer as string;
const hex = (h: string) => Uint8Array.from(Buffer.from(h, "hex"));
const args = (target: string) => [sv.addr(target), sv.u32(p.depth), sv.bytes(hex(p.root)), sv.bytes(hex(p.nullifier)), sv.bytes(hex(p.a)), sv.bytes(hex(p.b)), sv.bytes(hex(p.c))];
const ok = (await chain.read(src, d.radar, "verify_anon", args(TARGET))) === true;
const bad = (await chain.read(src, d.radar, "verify_anon", args(OTHER))) === false;
console.log(`${ok ? "✔" : "✘"} the testnet radar (${d.radar.slice(0, 8)}…) verifies the browser's proof`);
console.log(`${bad ? "✔" : "✘"} …and rejects it for another address`);
console.log(ok && bad ? "PASS" : "FAIL");
process.exit(ok && bad ? 0 : 1);
