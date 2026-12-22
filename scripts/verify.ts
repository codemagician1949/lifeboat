/**
 * `bun run verify`: every test, then the testnet demo replay. Ends with PASS/FAIL.
 *
 *   SKIP_TESTNET=1   only the offline checks
 *   API_URL=...      also run the backend e2e against that API
 *   WEB_URL=...      also run the browser e2e (needs Chrome and API_URL)
 *   KANI=1           also run the Kani proofs of the policy math (needs cargo-kani)
 *
 * A step that exits with code 2 reports SKIPPED (the CCTP run without a funded
 * Base Sepolia key); it is counted as not run, not as a failure.
 */
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";

const root = fileURLToPath(new URL("..", import.meta.url));
const steps: [string, string[], string?][] = [
  ["cargo fmt --check", ["cargo", "fmt", "--all", "--check"]],
  // The factory tests import the compiled account contract, so build it first (as CI does).
  ["build lifeboat-account wasm", ["stellar", "contract", "build", "--package", "lifeboat-account"]],
  ["cargo clippy -D warnings", ["cargo", "clippy", "--workspace", "--all-targets", "--", "-D", "warnings"]],
  ["cargo test (contracts, property tests)", ["cargo", "test", "--workspace"]],
  ["bun test (SDK vectors, Copilot eval)", ["bun", "test"]],
  ["tsc --noEmit (SDK, CLI, services, scripts)", ["bun", "x", "tsc", "-p", "tsconfig.json", "--noEmit"]],
  ["web: tsc + vite build", ["bun", "run", "build"], "apps/web"],
];
if (process.env.KANI) steps.push(["Kani proofs (rolling cap, tiers, delays, overflow)", ["cargo", "kani", "-p", "policy-proofs", "-j", "4", "--output-format", "terse"]]);
if (!process.env.SKIP_TESTNET) {
  steps.push(["testnet demo replay (22 scenes)", ["bun", "run", "scripts/demo-e2e.ts"]]);
  steps.push(["proof: claims checked against testnet + GitHub only", ["bun", "run", "scripts/proof.ts"]]);
  steps.push(["exchange deposit to a muxed W… address", ["bun", "run", "scripts/deposit-e2e.ts"]]);
  steps.push(["move an existing wallet in (SEP-5 phrase → sweep)", ["bun", "run", "scripts/migrate-e2e.ts"]]);
  steps.push(["Protected-mode sample wallet", ["bun", "run", "examples/protected-wallet/run.ts"]]);
  steps.push(["air-gapped guardian veto via multi-part QR (CLI)", ["bun", "run", "scripts/airgap-e2e.ts"]]);
  steps.push(["owner recovery after a lost phone (CLI, online + air-gapped)", ["bun", "run", "scripts/recovery-e2e.ts"]]);
  steps.push(["SEP-45/SEP-24 anchor cash-out and top-up", ["bun", "run", "scripts/anchor-e2e.ts"]]);
  steps.push(["CCTP Base Sepolia → Lifeboat (skips without a funded key)", ["bun", "run", "scripts/cctp-e2e.ts"]]);
}
if (process.env.API_URL) {
  steps.push(["backend e2e (relayer, indexer, alerts, Copilot)", ["bun", "run", "scripts/services-e2e.ts"]]);
  steps.push(["MCP server e2e (read tools, queue-only writes)", ["bun", "run", "scripts/mcp-e2e.ts"]]);
}
if (process.env.WEB_URL) steps.push(["browser e2e (real WebAuthn passkey)", ["bun", "run", "scripts/web-e2e.ts"]]);

type Outcome = "PASS" | "FAIL" | "SKIPPED";
const results: [string, Outcome, number][] = [];
for (const [name, cmd, cwd] of steps) {
  console.log(`\n━━ ${name}`);
  const t = Date.now();
  const r = spawnSync(cmd[0]!, cmd.slice(1), { cwd: cwd ? root + cwd : root, stdio: "inherit", env: { ...process.env, LIFEBOAT_API: process.env.LIFEBOAT_API ?? process.env.API_URL } });
  results.push([name, r.status === 0 ? "PASS" : r.status === 2 ? "SKIPPED" : "FAIL", (Date.now() - t) / 1000]);
}

console.log("\n━━ Summary");
for (const [name, o, s] of results) console.log(`  ${o.padEnd(7)}  ${name}  (${s.toFixed(0)}s)`);
const failed = results.filter((r) => r[1] === "FAIL").length;
const skipped = results.filter((r) => r[1] === "SKIPPED").length;
const ran = results.length - skipped;
console.log(failed ? `\nFAIL: ${failed} of ${ran} steps failed` : `\nPASS: all ${ran} steps${skipped ? ` (${skipped} skipped, see above)` : ""}`);
process.exit(failed ? 1 : 0);
