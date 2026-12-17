/**
 * "Deposit from any chain", for real: USDC from Base Sepolia or Ethereum Sepolia into a Lifeboat
 * on Stellar testnet through Circle CCTP V2 and the Stellar CctpForwarder.
 *
 *   bun run cctp:e2e
 *
 * Needs a key with a little ETH (gas) and testnet USDC on Base Sepolia or
 * Ethereum Sepolia (CCTP_SOURCE=baseSepolia|ethSepolia picks one; by default
 * the first chain where the key holds both is used)
 * (https://faucet.circle.com, 20 USDC / 2h). The key is generated on first
 * run into .lifeboat/evm-testnet-key (gitignored, chmod 600); fund the
 * printed address and run again. Without funds the script exits 2 (SKIPPED).
 *
 * Steps: approve → depositForBurnWithHook (hook names the Lifeboat) →
 * Circle attestation → mint_and_forward on Stellar (sponsored, no Lifeboat
 * key involved) → the Lifeboat's USDC balance goes up.
 */
import { existsSync, readFileSync, writeFileSync, chmodSync, mkdirSync } from "node:fs";
import { Keypair } from "@stellar/stellar-sdk";
import { createPublicClient, createWalletClient, http, type Hex } from "viem";
import { privateKeyToAccount, generatePrivateKey } from "viem/accounts";
import { baseSepolia, sepolia } from "viem/chains";
import {
  CCTP_TESTNET,
  Chain,
  depositForBurnWithHookData,
  erc20AllowanceData,
  erc20ApproveData,
  erc20BalanceOfData,
  fastFee,
  isDepositTo,
  mintAndForward,
  parseCctpMessage,
  scval as sv,
  waitForAttestation,
} from "../packages/sdk/src/index.ts";

const KEY_FILE = ".lifeboat/evm-testnet-key";
if (!existsSync(KEY_FILE)) {
  mkdirSync(".lifeboat", { recursive: true });
  writeFileSync(KEY_FILE, generatePrivateKey());
  chmodSync(KEY_FILE, 0o600);
}
const evm = privateKeyToAccount(readFileSync(KEY_FILE, "utf8").trim() as Hex);
const amount = BigInt(process.env.CCTP_AMOUNT ?? "1000000"); // 1 USDC (6 dp)
const SOURCES = [
  { key: "baseSepolia", src: CCTP_TESTNET.sources.baseSepolia, viem: baseSepolia },
  { key: "ethSepolia", src: CCTP_TESTNET.sources.ethSepolia, viem: sepolia },
] as const;
const funds = async (s: (typeof SOURCES)[number]) => {
  const p = createPublicClient({ chain: s.viem, transport: http(s.src.rpc) });
  const eth = await p.getBalance({ address: evm.address }).catch(() => 0n);
  const usdc = BigInt((await p.call({ to: s.src.usdc as Hex, data: erc20BalanceOfData(evm.address) as Hex }).catch(() => ({ data: "0x0" as Hex }))).data ?? "0x0");
  console.log(`  ${s.src.name}: ${Number(eth) / 1e18} ETH, ${Number(usdc) / 1e6} USDC`);
  return { eth, usdc };
};
console.log(`\nDeposit from any chain → Lifeboat\n  sender ${evm.address}`);
let picked: (typeof SOURCES)[number] | null = null;
for (const s of SOURCES.filter((x) => !process.env.CCTP_SOURCE || x.key === process.env.CCTP_SOURCE)) {
  const f = await funds(s);
  if (!picked && f.eth > 0n && f.usdc >= amount) picked = s;
}
if (!picked) {
  console.log(
    `\n  SKIPPED: fund ${evm.address} with a little ETH (gas) and ≥ ${Number(amount) / 1e6} USDC on the same chain:\n` +
      `  Base Sepolia or Ethereum Sepolia (USDC: https://faucet.circle.com), then run \`bun run cctp:e2e\` again.\n`,
  );
  process.exit(2);
}
const src = picked.src;
const pub = createPublicClient({ chain: picked.viem, transport: http(src.rpc) });
const wallet = createWalletClient({ chain: picked.viem, transport: http(src.rpc), account: evm });

const d = await Bun.file("deployments/testnet.json").json();
const lifeboat: string = process.env.CCTP_TO ?? d.account;
const chain = new Chain();

const call = async (data: Hex, to = src.usdc as Hex) => BigInt((await pub.call({ to, data })).data ?? "0x0");
// Read-only simulation needs an existing source account: use the deployer
// (a random, unfunded key makes every read fail). Errors are not swallowed.
const usdcStellar = async () => BigInt((await chain.read(d.deployer, CCTP_TESTNET.stellar.usdc, "balance", [sv.addr(lifeboat)])) as bigint);

console.log(`\n  using ${src.name} (CCTP domain ${src.domain}) → Lifeboat ${lifeboat}\n`);

const before = await usdcStellar();
const maxFee = await fastFee(amount, src.domain);
const allowance = await call(erc20AllowanceData(evm.address, src.tokenMessenger) as Hex);
if (allowance < amount) {
  const h = await wallet.sendTransaction({ to: src.usdc as Hex, data: erc20ApproveData(src.tokenMessenger, amount) as Hex });
  await pub.waitForTransactionReceipt({ hash: h });
  console.log(`  ✔ approve ${h}`);
}
const burn = await wallet.sendTransaction({
  to: src.tokenMessenger as Hex,
  data: depositForBurnWithHookData({ amount, recipient: lifeboat, source: src, maxFee, minFinality: 1000 }) as Hex,
});
const rcpt = await pub.waitForTransactionReceipt({ hash: burn });
if (rcpt.status !== "success") throw new Error(`burn reverted: ${burn}`);
console.log(`  ✔ depositForBurnWithHook ${src.explorer}/tx/${burn}`);

const att = await waitForAttestation(src.domain, burn, { tries: 180, every: 5000 });
const m = parseCctpMessage(att.message);
if (!isDepositTo(m, lifeboat)) throw new Error("attested message does not forward to the Lifeboat");
console.log(`  ✔ Circle attested: ${Number(m.amount) / 1e6} USDC, fee ${Number(m.feeExecuted) / 1e6}, forwards to the Lifeboat`);

const sponsor = Keypair.random();
await chain.fund(sponsor.publicKey());
const minted = await mintAndForward(chain, sponsor, att);
const want = (m.amount - m.feeExecuted) * 10n; // 6 dp → 7 dp
console.log(`  ✔ mint_and_forward on Stellar ${minted.hash}`);
// 1. The balance, polled until the RPC reflects the mint ledger.
let got = 0n;
for (let i = 0; i < 10 && got !== want; i++) {
  if (i) await Bun.sleep(3000);
  got = (await usdcStellar()) - before;
}
console.log(`  ${got === want ? "✔" : "✘"} Lifeboat USDC +${Number(got) / 1e7} (expected +${Number(want) / 1e7})`);
// 2. Independent evidence from Horizon: the forwarder paid exactly that to the Lifeboat, nobody else.
type Change = { type: string; from?: string; to?: string; amount: string; asset_code?: string };
let moves: Change[] = [];
for (let i = 0; i < 10 && !moves.length; i++) {
  if (i) await Bun.sleep(3000);
  const r = await fetch(`https://horizon-testnet.stellar.org/transactions/${minted.hash}/operations`);
  if (r.ok) moves = ((await r.json())._embedded.records[0]?.asset_balance_changes ?? []) as Change[];
}
const toLifeboat = moves.filter((c) => c.type === "transfer" && c.to === lifeboat && c.asset_code === "USDC");
const horizonOk = toLifeboat.length === 1 && BigInt(Math.round(Number(toLifeboat[0]!.amount) * 1e7)) === want && toLifeboat[0]!.from === CCTP_TESTNET.stellar.forwarder;
console.log(`  ${horizonOk ? "✔" : "✘"} Horizon: forwarder → Lifeboat ${toLifeboat[0]?.amount ?? "nothing"} USDC`);
const ok = got === want && horizonOk;
const out = { at: new Date().toISOString(), source: src.name, sourceDomain: src.domain, burnLink: `${src.explorer}/tx/${burn}`, lifeboat, burnTx: burn, mintTx: minted.hash, amount: m.amount.toString(), fee: m.feeExecuted.toString(), received: got.toString(), ok };
await Bun.write("deployments/testnet-cctp.json", JSON.stringify(out, null, 2) + "\n");
console.log(`\n${ok ? "PASS" : "FAIL"}\n`);
process.exit(ok ? 0 : 1);
