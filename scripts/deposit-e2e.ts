/**
 * Exchange-style deposit to a Lifeboat through a CAP-84 muxed contract
 * address (W…), on testnet: a plain G-account sends XLM to the W address;
 * the Lifeboat's balance goes up and the transfer event carries the id.
 *
 *   bun run deposit:e2e
 */
import { Keypair, rpc, scValToNative } from "@stellar/stellar-sdk";
import { Chain, depositAddress, scval as sv } from "../packages/sdk/src/index.ts";

const d = await Bun.file("deployments/testnet.json").json();
const chain = new Chain();
const XLM = d.assets.XLM as string;
const id = BigInt(Date.now()) % 1_000_000n; // a fresh tag per run
const w = depositAddress(d.account, id);

console.log(`\nDeposit to a muxed contract address (CAP-84)\n  Lifeboat ${d.account}\n  deposit address ${w} (id ${id})\n`);
const exchange = Keypair.random();
await chain.fund(exchange.publicKey());
const bal = async () => BigInt((await chain.read(exchange.publicKey(), XLM, "balance", [sv.addr(d.account)])) as bigint);
const before = await bal();
const r = await chain.invoke(exchange, XLM, "transfer", [sv.addr(exchange.publicKey()), sv.addr(w), sv.i128(25_0000000n)]);
const after = await bal();

const server = new rpc.Server(chain.rpcUrl);
const ev = await server.getEvents({ startLedger: r.ledger, endLedger: r.ledger + 1, filters: [{ type: "contract", contractIds: [XLM] }], limit: 50 } as unknown as rpc.Api.GetEventsRequest);
const mine = ev.events.find((e) => e.txHash === r.hash && String(scValToNative(e.topic[0]!)) === "transfer");
const data = mine ? (scValToNative(mine.value) as Record<string, unknown>) : {};
const topics = mine ? mine.topic.map((t) => String(scValToNative(t))) : [];

const checks: [boolean, string][] = [
  [after - before === 25_0000000n, `Lifeboat balance +${Number(after - before) / 1e7} XLM`],
  [topics[2] === d.account, "transfer event names the plain C-address as recipient"],
  [String(data.to_muxed_id) === String(id), `event carries to_muxed_id = ${String(data.to_muxed_id)}`],
];
for (const [ok, m] of checks) console.log(`  ${ok ? "✔" : "✘"} ${m}`);
console.log(`  tx ${r.hash}`);
await Bun.write("deployments/testnet-deposit.json", JSON.stringify({ at: new Date().toISOString(), lifeboat: d.account, address: w, id: String(id), tx: r.hash }, null, 2) + "\n");
const ok = checks.every((c) => c[0]);
console.log(`\n${ok ? "PASS" : "FAIL"}\n`);
process.exit(ok ? 0 : 1);
