/**
 * The day-1 gate (CLAUDE.md §3), on Stellar testnet:
 *   a guardian's ML-DSA-65 signature vetoes a queued transfer
 *   and rescues the funds to the committed vault.
 *
 * Also proves on-chain: passkey (WebAuthn) owner auth through __check_auth,
 * live oracle pricing (Reflector + RedStone), and that the TypeScript
 * digest equals the contract's.
 *
 * Run: bun run gate   (after `stellar contract build`)
 */
import { readFileSync, writeFileSync, mkdirSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { Asset, Keypair } from "@stellar/stellar-sdk";
import { Chain, GuardianKey, SoftPasskey, Ed25519Key, ownerDigest, actionDigest, scval as sv, DEFAULT_LIMITS } from "../packages/sdk/src/index.ts";
import { loadKeys, fromHex } from "./lib/keys.ts";

const REFLECTOR_CEX = "CCYOZJCOPG34LLQQ7N24YXBM7LL62R7ONMZ3G6WZAAYPB5OYKOMJRN63";
const REDSTONE = "CBIHT4HVRIT5OMVLSXZ44J2ZAXYBDDGOSCN3LTN2DOC6SWHDS5IP6BK3";
const XLM = 10_000_000n; // stroops per XLM

const chain = new Chain();
const keys = loadKeys();
const deployer = Keypair.fromSecret(keys.deployer);
const passkey = new SoftPasskey(fromHex(keys.ownerPasskey));
const device2 = new Ed25519Key(fromHex(keys.ownerDevice2));
const freezeKey = new Ed25519Key(fromHex(keys.freezeKey));
const guardian = new GuardianKey(fromHex(keys.guardians[0]!));
const native = Asset.native().contractId(chain.passphrase);
const root = fileURLToPath(new URL("../", import.meta.url));
const wasm = (n: string) => new Uint8Array(readFileSync(`${root}target/wasm32v1-none/release/${n}.wasm`));
const link = (h: string) => `https://stellar.expert/explorer/testnet/tx/${h}`;
const results: Record<string, unknown> = {};

function step(name: string, hash: string, extra: Record<string, unknown> = {}) {
  results[name] = { hash, url: link(hash), ...extra };
  console.log(`✔ ${name.padEnd(22)} ${link(hash)}`);
}

async function main() {
  console.log("Lifeboat gate on testnet\n");
  await chain.fund(deployer.publicKey());
  const vault = Keypair.random().publicKey(); // stands in for the vault contract in this gate
  const bob = Keypair.random().publicKey();
  await chain.fund(vault);
  await chain.fund(bob);

  // 1. price guard: XLM priced by the median of Reflector and RedStone.
  const pgHash = await chain.uploadWasm(deployer, wasm("price_guard"));
  const pg = await chain.deploy(
    deployer,
    pgHash,
    sv.priceGuardArgs(600n, 300, [
      {
        asset: native,
        decimals: 7,
        minSources: 1,
        sources: [
          { type: "ReflectorSymbol", oracle: REFLECTOR_CEX, symbol: "XLM" },
          { type: "RedStone", adapter: REDSTONE, feed: "XLM", decimals: 8 },
        ],
      },
    ]),
  );
  step("deploy price-guard", pg.hash, { contract: pg.id });
  const xlmPrice = (await chain.read(deployer.publicKey(), pg.id, "price", [sv.addr(native)])) as bigint;
  console.log(`  XLM price from live oracles: $${Number(xlmPrice) / 1e7}`);

  // 2. the account: passkey owner + second device, one ML-DSA guardian.
  const accHash = await chain.uploadWasm(deployer, wasm("lifeboat_account"));
  const acc = await chain.deploy(deployer, accHash, [
    sv.config({
      owners: [{ passkey: passkey.publicKey }, { ed25519: device2.publicKey }],
      guardians: [guardian.keyHash],
      freezeKey: freezeKey.publicKey,
      vault,
      heir: null,
      priceGuard: pg.id,
      limits: DEFAULT_LIMITS,
    }),
  ]);
  step("deploy account", acc.hash, { contract: acc.id });

  const owner = {
    account: acc.id,
    sign: (payload: Uint8Array) => sv.ownerSignature(0, { passkey: passkey.sign(ownerDigest(acc.id, payload)) }),
  };

  // 3. fund it with 2,000 XLM.
  const fund = await chain.invoke(deployer, native, "transfer", [sv.addr(deployer.publicKey()), sv.addr(acc.id), sv.i128(2_000n * XLM)]);
  step("fund account", fund.hash);

  // 4. instant: 10 XLM to Bob, signed by the passkey, checked by __check_auth.
  const instant = await chain.invoke(deployer, native, "transfer", [sv.addr(acc.id), sv.addr(bob), sv.i128(10n * XLM)], [owner]);
  step("instant transfer", instant.hash, { instructions: instant.instructions });

  // 5. an over-cap instant transfer must fail.
  try {
    await chain.invoke(deployer, native, "transfer", [sv.addr(acc.id), sv.addr(bob), sv.i128(1_500n * XLM)], [owner]);
    throw new Error("over-cap instant transfer was NOT refused");
  } catch (e) {
    if (String(e).includes("NOT refused")) throw e;
    console.log("✔ over-cap instant transfer refused by __check_auth");
    results["over-cap refused"] = true;
  }

  // 6. queue the big one instead.
  const q = await chain.invoke(deployer, acc.id, "queue", [sv.addr(native), sv.addr(bob), sv.i128(1_500n * XLM)], [owner]);
  const id = BigInt(q.returnValue as number | bigint);
  step("queue 1,500 XLM", q.hash, { id: id.toString() });

  // 7. TS digest == contract digest.
  const expiry = (await chain.latestLedger()) + 500;
  const vetoAction: sv.GuardianAction = { type: "Veto", id };
  const onchain = (await chain.read(deployer.publicKey(), acc.id, "action_digest", [sv.guardianAction(vetoAction), sv.u64(1n), sv.u32(expiry)])) as Buffer;
  const local = actionDigest(chain.passphrase, acc.id, vetoAction, 1n, expiry);
  if (Buffer.compare(Buffer.from(local), onchain) !== 0) throw new Error("digest mismatch between SDK and contract");
  console.log("✔ SDK action digest matches the contract byte for byte");

  // 8. GATE (a): guardian vetoes with ML-DSA-65.
  const veto = await chain.invoke(deployer, acc.id, "veto", [sv.u64(id), sv.guardianSig(guardian.sign(chain.passphrase, acc.id, vetoAction, 1n, expiry))]);
  step("GATE guardian veto", veto.hash, { instructions: veto.instructions });
  const t = (await chain.read(deployer.publicKey(), acc.id, "get_transfer", [sv.u64(id)])) as { status: unknown };
  console.log(`  transfer ${id} status: ${JSON.stringify(t.status)}`);

  // 9. GATE (b): guardian rescues everything to the vault.
  const before = (await chain.read(deployer.publicKey(), native, "balance", [sv.addr(vault)])) as bigint;
  const rescueAction: sv.GuardianAction = { type: "Rescue", assets: [native] };
  const rescue = await chain.invoke(deployer, acc.id, "rescue", [
    sv.guardianSig(guardian.sign(chain.passphrase, acc.id, rescueAction, 2n, expiry)),
    sv.vec([sv.addr(native)]),
  ]);
  const after = (await chain.read(deployer.publicKey(), native, "balance", [sv.addr(vault)])) as bigint;
  const left = (await chain.read(deployer.publicKey(), native, "balance", [sv.addr(acc.id)])) as bigint;
  step("GATE rescue to vault", rescue.hash, { instructions: rescue.instructions, vaultGainedStroops: (after - before).toString() });
  console.log(`  vault gained ${(Number(after - before) / 1e7).toFixed(2)} XLM; account left with ${left}`);
  if (left !== 0n || after <= before) throw new Error("rescue did not move the funds to the vault");

  mkdirSync(`${root}deployments`, { recursive: true });
  writeFileSync(
    `${root}deployments/testnet-gate.json`,
    JSON.stringify(
      {
        network: "testnet",
        ranAt: new Date().toISOString(),
        priceGuard: pg.id,
        account: acc.id,
        vault,
        wasm: { price_guard: Buffer.from(pgHash).toString("hex"), lifeboat_account: Buffer.from(accHash).toString("hex") },
        xlmPriceUsd7: xlmPrice.toString(),
        steps: results,
      },
      (_k, v) => (typeof v === "bigint" ? v.toString() : v),
      2,
    ),
  );
  console.log("\nGATE PASSED — saved deployments/testnet-gate.json");
}

main().catch((e) => {
  console.error("\nGATE FAILED:", e.message, e.detail ?? "");
  process.exit(1);
});
