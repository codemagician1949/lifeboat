/**
 * The MCP server, live: spawns it over stdio like an AI client would and
 * calls every tool against the backend and the deployed testnet account.
 *
 *   bun run mcp:e2e        (needs the API: bun run api, or LIFEBOAT_API=…)
 */
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";

const d = await Bun.file("deployments/testnet.json").json();
const API = process.env.LIFEBOAT_API ?? process.env.API_URL ?? "http://localhost:8787";
const transport = new StdioClientTransport({ command: "bun", args: ["run", "services/mcp/src/index.ts"], env: { ...process.env, LIFEBOAT_API: API } as Record<string, string> });
const c = new Client({ name: "lifeboat-mcp-e2e", version: "1.0.0" });
await c.connect(transport);

let pass = 0;
let fail = 0;
const call = async (name: string, args: Record<string, unknown>) => {
  const r = await c.callTool({ name, arguments: args });
  const body = JSON.parse((r.content as { text: string }[])[0]!.text);
  if (r.isError) throw new Error(`${name}: ${body.error}`);
  return body;
};
const check = (ok: boolean, msg: string) => {
  console.log(`  ${ok ? "✔" : "✘"} ${msg}`);
  ok ? pass++ : fail++;
};

console.log(`\nLifeboat MCP over stdio → ${API}\n  account ${d.account}\n`);
const tools = (await c.listTools()).tools.map((t) => t.name);
check(tools.length === 7, `7 tools: ${tools.join(", ")}`);
const st = await call("get_status", { account: d.account });
check(typeof st.frozen === "boolean", `get_status: frozen=${st.frozen}, instant left $${(Number(st.instant_left) / 1e7).toFixed(2)}`);
const pol = await call("get_policy", { account: d.account });
check(pol.guardians >= 1, `get_policy: ${pol.guardians} guardian(s), vault ${String(pol.vault).slice(0, 6)}…`);
const small = await call("simulate_transfer", { account: d.account, to: d.people.bob, usd: 1 });
const big = await call("simulate_transfer", { account: d.account, to: d.people.robber, usd: 5000 });
check(big.outcome === "queued" || big.outcome === "blocked", `simulate $1 → ${small.outcome}; $5,000 → ${big.outcome}${big.delaySeconds ? ` (${big.delaySeconds / 3600}h)` : ""}`);
const pend = await call("list_pending", { account: d.account });
check(Array.isArray(pend), `list_pending: ${pend.length} waiting`);
if (pend.length) {
  const ex = await call("explain_transfer", { account: d.account, transfer_id: Number(pend[0].id), lang: "pcm" });
  check(typeof ex.score === "number", `explain_transfer (Pidgin): ${ex.score}/100, "${ex.headline}"`);
}
const q = await call("queue_transfer", { account: d.account, to: d.people.robber, usd: 20 });
check(q.signed === false && new URL(q.approvalUrl).searchParams.get("queue") === "1", `queue_transfer → approval link only (signed: ${q.signed})`);
const pc = await call("propose_contact", { account: d.account, contact: d.people.bob });
check(pc.signed === false, "propose_contact → approval link only");
const after = await call("get_status", { account: d.account });
check(after.open_transfers === st.open_transfers && after.open_proposals === st.open_proposals, "nothing changed on-chain: the MCP holds no keys");

await c.close();
console.log(`\n${pass}/${pass + fail} ${fail ? "FAIL" : "PASS"}\n`);
process.exit(fail ? 1 : 0);
