/**
 * Air-gapped guardian veto through the real CLI, on testnet (bun run airgap:e2e):
 *   1. `lifeboat keygen` makes a guardian key on the "offline machine";
 *   2. a fresh Lifeboat is deployed with that guardian, funded, and a big transfer queued;
 *   3. `lifeboat request … veto` builds the unsigned request (one QR);
 *   4. `lifeboat sign … --png` writes the ~9.6 KB response as numbered QR PNGs,
 *      and `--parts` prints the text those codes hold;
 *   5. `lifeboat submit` takes the parts in shuffled order and the veto lands on-chain.
 * A fresh account each run, so the shared demo accounts are never touched.
 */
import { spawnSync } from "node:child_process";
import { existsSync, mkdtempSync, readdirSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Keypair } from "@stellar/stellar-sdk";
import { Chain, USD, protect, protectedSend, scval as sv } from "../packages/sdk/src/index.ts";
import d from "../deployments/testnet.json" with { type: "json" };

let n = 0;
const ok = (m: string) => console.log(`  ✔ ${++n}. ${m}`);
function check(c: unknown, m: string): asserts c {
  if (!c) throw new Error(m);
}
const work = mkdtempSync(join(tmpdir(), "lifeboat-airgap-"));
const cliEnv = { ...process.env };
function cli(...args: string[]): string {
  const r = spawnSync("bun", ["run", "packages/cli/src/index.ts", ...args], { encoding: "utf8", env: cliEnv });
  if (r.status !== 0) throw new Error(`lifeboat ${args[0]} failed: ${r.stderr || r.stdout}`);
  return r.stdout;
}

console.log("Air-gapped guardian veto via the CLI, on testnet\n");
const chain = new Chain();
const fee = Keypair.random();
await chain.fund(fee.publicKey());
cliEnv.LIFEBOAT_SUBMITTER = fee.secret(); // only pays fees

const keyfile = join(work, "guardian.key");
cli("keygen", keyfile);
const keyHash = cli("whoami", keyfile).trim();
check(/^[0-9a-f]{64}$/.test(keyHash), "whoami printed no key hash");
ok(`offline machine: lifeboat keygen → guardian ${keyHash.slice(0, 12)}…`);

const owner = Keypair.random();
await chain.fund(owner.publicKey());
const lb = await protect({
  chain,
  submitter: owner,
  owner,
  factory: d.factory,
  priceGuard: d.priceGuard,
  guardians: [new Uint8Array(Buffer.from(keyHash, "hex"))],
  vault: d.vault,
  limits: { instantCap: 5n * USD, contactCap: 5n * USD },
});
await chain.invoke(owner, d.assets.XLM, "transfer", [sv.addr(owner.publicKey()), sv.addr(lb.client.id), sv.i128(200_0000000n)]);
const q = await protectedSend(lb, d.assets.XLM, Keypair.random().publicKey(), 150_0000000n);
check(q.mode === "queued", "the big transfer should have queued");
ok(`fresh Lifeboat ${lb.client.id.slice(0, 8)}…, 150 XLM queued as #${q.id}`);

const reqOut = cli("request", lb.client.id, "veto", q.id.toString(), "--guardian", keyHash);
const request = reqOut.split("\n").find((l) => l.trim().startsWith("lifeboat:"))?.trim();
check(request, "no request text printed");
ok(`online machine: lifeboat request → ${request.length}-char request (one QR)`);

const pngDir = join(work, "qr");
cli("sign", keyfile, request, "--png", pngDir);
const pngs = readdirSync(pngDir).filter((f) => f.endsWith(".png")).sort((a, b) => parseInt(a.split("-")[2]!) - parseInt(b.split("-")[2]!));
const parts = cli("sign", keyfile, request, "--parts").split("\n").filter((l) => l.startsWith("LB1:"));
check(pngs.length >= 2 && pngs.length === parts.length, `expected matching PNGs and parts, got ${pngs.length} / ${parts.length}`);
ok(`offline machine: lifeboat sign → ${pngs.length} QR codes (${pngs[0]}, …)`);

const shuffled = [...parts].reverse();
const sub = cli("submit", ...shuffled);
check(/submitted/.test(sub), sub);
const t = await lb.client.getTransfer(q.id);
check(String(t.status[0]) === "Vetoed", `transfer status is ${String(t.status[0])}`);
ok(`online machine: lifeboat submit (parts scanned in reverse order) → vetoed on-chain ${sub.match(/tx\/(\w+)/)?.[1]?.slice(0, 10)}…`);

check(existsSync(keyfile), "key file vanished");
console.log(`\nPASS: ${n} checks`);
