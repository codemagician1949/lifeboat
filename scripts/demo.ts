/**
 * `bun run demo`: one command for judges.
 *
 * Starts the backend (relayer, indexer, alerts, keeper, Copilot) and the web
 * app locally, against the Lifeboat contracts already deployed on Stellar
 * testnet (deployments/testnet.json), then opens the browser.
 *
 * No keys needed: if RELAYER_SECRET is unset the API makes a throwaway testnet
 * key and funds it from friendbot. No ANTHROPIC_API_KEY? The Copilot uses its
 * rule-based explainer.
 */
import { spawn } from "node:child_process";
import { fileURLToPath } from "node:url";
import { mkdirSync } from "node:fs";

const root = fileURLToPath(new URL("..", import.meta.url));
const API_PORT = process.env.PORT ?? "8787";
const WEB_PORT = "5173";
mkdirSync(`${root}.lifeboat`, { recursive: true });
const procs: ReturnType<typeof spawn>[] = [];

function run(name: string, cmd: string[], env: Record<string, string> = {}, cwd = root) {
  const p = spawn(cmd[0]!, cmd.slice(1), { cwd, env: { ...process.env, ...env }, stdio: ["ignore", "pipe", "pipe"] });
  const tag = (s: string) => s.split("\n").filter(Boolean).map((l) => `[${name}] ${l}`).join("\n");
  p.stdout!.on("data", (d) => console.log(tag(String(d))));
  p.stderr!.on("data", (d) => console.error(tag(String(d))));
  p.on("exit", (c) => { if (c) { console.error(`[${name}] exited with ${c}`); stop(1); } });
  procs.push(p);
}
function stop(code = 0) {
  for (const p of procs) p.kill();
  process.exit(code);
}
process.on("SIGINT", () => stop());

console.log("Lifeboat demo: Stellar testnet. Ctrl-C to stop.\n");
run("api", ["bun", "run", "services/api/src/server.ts"], {
  PORT: API_PORT,
  APP_URL: `http://localhost:${WEB_PORT}`,
  INDEXER_DB: process.env.INDEXER_DB ?? `${root}.lifeboat/demo-indexer.sqlite`,
});

for (let i = 0; i < 60; i++) {
  try {
    if ((await fetch(`http://localhost:${API_PORT}/health`)).ok) break;
  } catch {}
  await new Promise((r) => setTimeout(r, 1000));
}

run("web", ["bun", "x", "vite", "--port", WEB_PORT, "--strictPort"], { VITE_API_URL: `http://localhost:${API_PORT}` }, `${root}apps/web`);
await new Promise((r) => setTimeout(r, 2500));
const url = `http://localhost:${WEB_PORT}`;
console.log(`\n  Open ${url}  (guardian/owner practice: ${url}/app)\n`);
if (!process.env.NO_OPEN) spawn(process.platform === "darwin" ? "open" : "xdg-open", [url], { stdio: "ignore" }).on("error", () => {});
