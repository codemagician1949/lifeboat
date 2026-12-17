/**
 * Anonymous scam-radar reports, live on testnet.
 *
 *   bun run zk:live
 *
 * Sends real Semaphore v4 proofs (the ones in contracts/scam-radar/src/zk_fixture.rs,
 * made by @semaphore-protocol/proof with the official ceremony keys) to the
 * deployed radar's `verify_anon` and records the results and the on-chain
 * cost in deployments/testnet-zk.json:
 *   1. a member's proof for TARGET verifies (sent as a real transaction);
 *   2. the same proof for another address is rejected;
 *   3. a proof made when the member was alone (tree depth 1) verifies.
 *
 * Joining the group needs a Lifeboat at least 7 days old; until the demo
 * accounts are, `join` and `report_anon` are covered by the Rust tests only.
 */
import { readFileSync, writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { Keypair } from "@stellar/stellar-sdk";
import { Chain, scval as sv } from "../packages/sdk/src/index.ts";
import { loadKeys } from "./lib/keys.ts";

const root = fileURLToPath(new URL("../", import.meta.url));
const d = JSON.parse(readFileSync(`${root}deployments/testnet.json`, "utf8"));
const fx = readFileSync(`${root}contracts/scam-radar/src/zk_fixture.rs`, "utf8");
const str = (name: string) => fx.match(new RegExp(`pub const ${name}: &str = "([A-Z0-9]+)"`))![1]!;
const num = (name: string) => Number(fx.match(new RegExp(`pub const ${name}: u32 = (\\d+)`))![1]);
const hexOf = (name: string) =>
  Uint8Array.from(Buffer.from(fx.match(new RegExp(`pub const ${name}: \\[u8; \\d+\\] =\\s*hex!\\(\\s*"([0-9a-f]+)"`))![1]!, "hex"));
const proof = (p: string) => ({
  depth: num(`${p}_DEPTH`),
  root: hexOf(`${p}_ROOT`),
  nullifier: hexOf(`${p}_NULLIFIER`),
  a: hexOf(`${p}_A`),
  b: hexOf(`${p}_B`),
  c: hexOf(`${p}_C`),
});
const args = (target: string, p: ReturnType<typeof proof>) => [
  sv.addr(target),
  sv.u32(p.depth),
  sv.bytes(p.root),
  sv.bytes(p.nullifier),
  sv.bytes(p.a),
  sv.bytes(p.b),
  sv.bytes(p.c),
];

const chain = new Chain();
const deployer = Keypair.fromSecret(loadKeys().deployer);
const TARGET = str("TARGET");
const OTHER = str("OTHER");
const P1 = proof("P1");
const SOLO = proof("SOLO");
const out: { check: string; ok: boolean; detail: string }[] = [];
const check = (name: string, ok: boolean, detail: string) => {
  out.push({ check: name, ok, detail });
  console.log(`  ${ok ? "✔" : "✘"} ${name}: ${detail}`);
};

console.log(`Anonymous radar reports on testnet, radar ${d.radar}`);
const r = await chain.invoke(deployer, d.radar, "verify_anon", args(TARGET, P1));
check(
  "a member's proof verifies on-chain",
  r.returnValue === true,
  `returned ${String(r.returnValue)}; ${r.instructions.toLocaleString()} CPU instructions (depth ${P1.depth}, 4 public inputs); tx ${r.hash}`,
);
const wrong = await chain.read(deployer.publicKey(), d.radar, "verify_anon", args(OTHER, P1));
check("the same proof can't report another address", wrong === false, `verify_anon(OTHER) = ${String(wrong)}`);
const solo = await chain.read(deployer.publicKey(), d.radar, "verify_anon", args(TARGET, SOLO));
check("a depth-1 proof (one-member group) verifies", solo === true, `verify_anon = ${String(solo)}`);
const group = (await chain.read(deployer.publicKey(), d.radar, "group")) as { size: number };
check("the group is on-chain (no admin list)", typeof group.size !== "undefined", `group size ${group.size}`);

const ok = out.every((c) => c.ok);
writeFileSync(
  `${root}deployments/testnet-zk.json`,
  JSON.stringify(
    {
      radar: d.radar,
      ranAt: new Date().toISOString(),
      verifyTx: `https://stellar.expert/explorer/testnet/tx/${r.hash}`,
      cpuInstructions: r.instructions,
      // The proof itself, so /proof can re-check it live against the radar.
      proof: {
        target: TARGET,
        other: OTHER,
        depth: P1.depth,
        root: Buffer.from(P1.root).toString("hex"),
        nullifier: Buffer.from(P1.nullifier).toString("hex"),
        a: Buffer.from(P1.a).toString("hex"),
        b: Buffer.from(P1.b).toString("hex"),
        c: Buffer.from(P1.c).toString("hex"),
      },
      proofSource: "contracts/scam-radar/src/zk_fixture.rs (@semaphore-protocol/proof 4.14.5, official Semaphore v4 ceremony keys)",
      checks: out,
      ok,
    },
    null,
    2,
  ) + "\n",
);
console.log(`\n${ok ? "PASS" : "FAIL"}: ${out.filter((c) => c.ok).length}/${out.length}. Written to deployments/testnet-zk.json`);
process.exit(ok ? 0 : 1);
