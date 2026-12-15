/**
 * `bun run verify`: every test, then the testnet demo replay. Ends with PASS/FAIL.
 *
 *   SKIP_TESTNET=1   only the offline checks
 *   API_URL=...      also run the backend e2e against that API
 *   WEB_URL=...      also run the browser e2e (needs Chrome and API_URL)
 */
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";

const root = fileURLToPath(new URL("..", import.meta.url));
const steps: [string, string[], string?][] = [
  ["cargo fmt --check", ["cargo", "fmt", "--all", "--check"]],
  ["cargo clippy -D warnings", ["cargo", "clippy", "--workspace", "--all-targets", "--", "-D", "warnings"]],
  ["cargo test (contracts, property tests)", ["cargo", "test", "--workspace"]],
  ["bun test (SDK vectors, Copilot eval)", ["bun", "test"]],
  ["tsc --noEmit (SDK, CLI, services, scripts)", ["bun", "x", "tsc", "-p", "tsconfig.json", "--noEmit"]],
  ["web: tsc + vite build", ["bun", "run", "build"], "apps/web"],
];
if (!process.env.SKIP_TESTNET) steps.push(["testnet demo replay (22 scenes)", ["bun", "run", "scripts/demo-e2e.ts"]]);
if (process.env.API_URL) steps.push(["backend e2e (relayer, indexer, alerts, Copilot)", ["bun", "run", "scripts/services-e2e.ts"]]);
if (process.env.WEB_URL) steps.push(["browser e2e (real WebAuthn passkey)", ["bun", "run", "scripts/web-e2e.ts"]]);

const results: [string, boolean, number][] = [];
for (const [name, cmd, cwd] of steps) {
  console.log(`\n━━ ${name}`);
  const t = Date.now();
  const r = spawnSync(cmd[0]!, cmd.slice(1), { cwd: cwd ? root + cwd : root, stdio: "inherit" });
  results.push([name, r.status === 0, (Date.now() - t) / 1000]);
}

console.log("\n━━ Summary");
for (const [name, ok, s] of results) console.log(`  ${ok ? "PASS" : "FAIL"}  ${name}  (${s.toFixed(0)}s)`);
const failed = results.filter((r) => !r[1]).length;
console.log(failed ? `\nFAIL: ${failed} of ${results.length} steps failed` : `\nPASS: all ${results.length} steps`);
process.exit(failed ? 1 : 0);
