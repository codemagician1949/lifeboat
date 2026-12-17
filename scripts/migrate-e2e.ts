/**
 * "Move your existing wallet into Lifeboat", on testnet: an ordinary Stellar
 * wallet (made from a recovery phrase, SEP-5) sweeps its XLM into a Lifeboat
 * with one signed transfer. Checks the old account keeps exactly its reserve
 * plus a fee buffer, and the Lifeboat receives the rest.
 *
 *   bun run migrate:e2e
 */
import { Asset } from "@stellar/stellar-sdk";
import { Chain, FEE_BUFFER, buildSweepTx, planSweep, scval as sv, signWithKey, walletKeyFrom } from "../packages/sdk/src/index.ts";

const d = await Bun.file("deployments/testnet.json").json();
const chain = new Chain();
const XLM = d.assets.XLM as string;

// A throwaway phrase each run, so no real key is ever involved. SEP-5 derivation doesn't check
// the BIP-39 checksum, so any 12 words make a valid key.
const words = Array.from({ length: 12 }, () => Math.random().toString(36).replace(/[^a-z]/g, "").slice(0, 5) || "lifeboat");
const old = walletKeyFrom(words.join(" "));
console.log(`\nMove an existing wallet into Lifeboat\n  old wallet ${old.publicKey()} (from a 12-word phrase, SEP-5)\n  Lifeboat   ${d.account}\n`);
await chain.fund(old.publicKey());

const bal = async (who: string) => BigInt((await chain.read(old.publicKey(), XLM, "balance", [sv.addr(who)])) as bigint);
const lbBefore = await bal(d.account);
const [line] = await planSweep(chain, old.publicKey(), [{ code: "XLM", sac: XLM, asset: Asset.native() }]);
console.log(`  plan: holds ${Number(line!.balance) / 1e7} XLM, moves ${Number(line!.send) / 1e7} XLM (${line!.note})`);

const unsigned = await buildSweepTx(chain, old.publicKey(), d.account, XLM, line!.send);
const r = await chain.submitXdr(signWithKey(unsigned, old, chain.passphrase), "sweep");
const lbAfter = await bal(d.account);
const left = BigInt((await chain.server.getAccountEntry(old.publicKey())).balance);

const checks: [boolean, string][] = [
  [lbAfter - lbBefore === line!.send, `Lifeboat balance +${Number(lbAfter - lbBefore) / 1e7} XLM`],
  [left > 10_000_000n && left <= 10_000_000n + FEE_BUFFER, `old wallet keeps ${Number(left) / 1e7} XLM (1 XLM reserve + fee buffer, minus the fee)`],
];
for (const [ok, m] of checks) console.log(`  ${ok ? "✔" : "✘"} ${m}`);
console.log(`  tx ${r.hash}`);
await Bun.write("deployments/testnet-migrate.json", JSON.stringify({ at: new Date().toISOString(), lifeboat: d.account, from: old.publicKey(), moved: line!.send.toString(), tx: r.hash }, null, 2) + "\n");
const ok = checks.every((c) => c[0]);
console.log(`\n${ok ? "PASS" : "FAIL"}\n`);
process.exit(ok ? 0 : 1);
