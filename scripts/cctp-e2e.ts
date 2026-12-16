/**
 * "Deposit from any chain", for real: USDC from Base Sepolia into a Lifeboat
 * on Stellar testnet through Circle CCTP V2 and the Stellar CctpForwarder.
 *
 *   bun run cctp:e2e
 *
 * Needs a Base Sepolia key with a little ETH (gas) and testnet USDC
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
import { baseSepolia } from "viem/chains";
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
const src = CCTP_TESTNET.sources.baseSepolia;
const pub = createPublicClient({ chain: baseSepolia, transport: http(src.rpc) });
const wallet = createWalletClient({ chain: baseSepolia, transport: http(src.rpc), account: evm });

const d = await Bun.file("deployments/testnet.json").json();
const lifeboat: string = process.env.CCTP_TO ?? d.account;
const amount = BigInt(process.env.CCTP_AMOUNT ?? "1000000"); // 1 USDC (6 dp)
const chain = new Chain();

const call = async (data: Hex, to = src.usdc as Hex) => BigInt((await pub.call({ to, data })).data ?? "0x0");
const usdcStellar = async () => {
  const s = Keypair.random().publicKey();
  return BigInt((await chain.read(s, CCTP_TESTNET.stellar.usdc, "balance", [sv.addr(lifeboat)]).catch(() => 0n)) as bigint);
};

console.log(`\nDeposit from any chain: ${src.name} → Lifeboat ${lifeboat}\n  sender ${evm.address}\n`);
const eth = await pub.getBalance({ address: evm.address });
const usdc = await call(erc20BalanceOfData(evm.address) as Hex);
console.log(`  sender has ${Number(eth) / 1e18} ETH, ${Number(usdc) / 1e6} USDC`);
if (eth === 0n || usdc < amount) {
  console.log(
    `\n  SKIPPED: fund ${evm.address} on Base Sepolia with a little ETH and ≥ ${Number(amount) / 1e6} USDC\n` +
      `  (USDC: https://faucet.circle.com), then run \`bun run cctp:e2e\` again.\n`,
  );
  process.exit(2);
}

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
const after = await usdcStellar();
const got = after - before;
const want = (m.amount - m.feeExecuted) * 10n; // 6 dp → 7 dp
console.log(`  ✔ mint_and_forward on Stellar ${minted.hash}`);
const ok = got === want;
console.log(`  ${ok ? "✔" : "✘"} Lifeboat USDC +${Number(got) / 1e7} (expected +${Number(want) / 1e7})`);
const out = { at: new Date().toISOString(), lifeboat, burnTx: burn, mintTx: minted.hash, amount: m.amount.toString(), fee: m.feeExecuted.toString(), received: got.toString(), ok };
await Bun.write("deployments/testnet-cctp.json", JSON.stringify(out, null, 2) + "\n");
console.log(`\n${ok ? "PASS" : "FAIL"}\n`);
process.exit(ok ? 0 : 1);
