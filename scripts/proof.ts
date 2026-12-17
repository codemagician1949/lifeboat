/**
 * bun run proof
 *
 * Checks Lifeboat's claims against public sources only (Stellar testnet RPC,
 * Horizon, GitHub). Needs no keys, wallet or running service. Exit 0 = every
 * check passed. The same checks run in the browser at /proof.
 */
import { existsSync, readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { runProof, type ProofCheck } from "../packages/sdk/src/index.ts";

const root = fileURLToPath(new URL("../", import.meta.url));
const deployments = JSON.parse(readFileSync(`${root}deployments/testnet.json`, "utf8"));
const demo = JSON.parse(readFileSync(`${root}deployments/testnet-demo.json`, "utf8"));
const cctpFile = `${root}deployments/testnet-cctp.json`;
const cctp = existsSync(cctpFile) ? JSON.parse(readFileSync(cctpFile, "utf8")) : undefined;
const apiUrl = process.env.API_URL ?? "https://api-production-49a0475c.up.railway.app";

console.log(`Lifeboat proof: checking claims against testnet + GitHub (demo run ${demo.ranAt})\n`);
const mark = { pass: "✔", fail: "✘", skip: "–" } as const;
const checks = await runProof({ deployments, demo, apiUrl, cctp }, (c: ProofCheck) => {
  console.log(`  ${mark[c.status]} [${c.group}] ${c.claim}\n      ${c.evidence}${c.link ? `\n      ${c.link}` : ""}`);
});
const failed = checks.filter((c) => c.status === "fail").length;
const passed = checks.filter((c) => c.status === "pass").length;
console.log(`\n${failed ? "FAIL" : "PASS"}: ${passed}/${checks.length} claims checked${failed ? `, ${failed} failed` : ""}`);
process.exit(failed ? 1 : 0);
