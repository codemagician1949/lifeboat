/**
 * Deploys Lifeboat to testnet. Resumable: anything already recorded in
 * deployments/testnet.json is reused. Safe to re-run.
 *
 *   price-guard  XLM = median(Reflector, RedStone); testnet USDC = 1.0
 *   vault        owner passkey + offline recovery key (two keys), heir switch
 *   factory      immutable, account Wasm fixed at deploy
 *   account      "Mum": deployed by the factory with her passkey's signature
 *   decoy        same Wasm, its own passkey/guardian/vault, small balance
 *   scam-radar   advisory, weighted guardian reports; reads the factory registry
 *
 * Run: stellar contract build && bun run scripts/deploy-testnet.ts
 */
import { existsSync, readFileSync, readdirSync, writeFileSync, mkdirSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { createHash } from "node:crypto";
import { Asset, Keypair } from "@stellar/stellar-sdk";
const sha256 = (b: Uint8Array) => new Uint8Array(createHash("sha256").update(b).digest());
import {
  Chain,
  GuardianKey,
  SoftPasskey,
  Ed25519Key,
  VaultClient,
  deployDigest,
  scval as sv,
  DEFAULT_LIMITS,
  USD,
} from "../packages/sdk/src/index.ts";
import { loadKeys, fromHex } from "./lib/keys.ts";

export const REFLECTOR_CEX = "CCYOZJCOPG34LLQQ7N24YXBM7LL62R7ONMZ3G6WZAAYPB5OYKOMJRN63";
export const REDSTONE = "CBIHT4HVRIT5OMVLSXZ44J2ZAXYBDDGOSCN3LTN2DOC6SWHDS5IP6BK3";
/** Circle's testnet USDC issuer. */
export const USDC_ISSUER = "GBBD47IF6LWK7P7MDEVSCWR7DPUWV3NY3DTQEVFL4NAT4AQH3ZLLFLA5";

const root = fileURLToPath(new URL("../", import.meta.url));
const OUT = `${root}deployments/testnet.json`;
const XLM = 10_000_000n;

type Deployments = Record<string, any>;
const load = (): Deployments => (existsSync(OUT) ? JSON.parse(readFileSync(OUT, "utf8")) : { network: "testnet" });
const save = (d: Deployments) => {
  mkdirSync(`${root}deployments`, { recursive: true });
  writeFileSync(OUT, JSON.stringify(d, (_k, v) => (typeof v === "bigint" ? v.toString() : v), 2) + "\n");
};
const link = (h: string) => `https://stellar.expert/explorer/testnet/tx/${h}`;

export async function deploy(chain = new Chain()) {
  const keys = loadKeys();
  const d = load();
  const deployer = Keypair.fromSecret(keys.deployer);
  const passkey = new SoftPasskey(fromHex(keys.ownerPasskey));
  const device2 = new Ed25519Key(fromHex(keys.ownerDevice2));
  const freezeKey = new Ed25519Key(fromHex(keys.freezeKey));
  const guardians = keys.guardians.map((g) => new GuardianKey(fromHex(g)));
  const recovery = new GuardianKey(fromHex(keys.vaultRecovery));
  const decoyPasskey = new SoftPasskey(fromHex(keys.decoyPasskey));
  const decoyGuardian = new GuardianKey(sha256(new TextEncoder().encode(keys.decoyPasskey + ":decoy-guardian")));
  const native = Asset.native().contractId(chain.passphrase);
  const usdc = new Asset("USDC", USDC_ISSUER).contractId(chain.passphrase);
  d.assets = { XLM: native, USDC: usdc };
  d.txs ??= {};

  await chain.fund(deployer.publicKey());
  d.deployer = deployer.publicKey();
  // Plain addresses for the story (recipients, heir, decoy vault).
  d.people ??= {
    heir: Keypair.random().publicKey(),
    bob: Keypair.random().publicKey(),
    landlord: Keypair.random().publicKey(),
    robber: Keypair.random().publicKey(),
    decoyVault: Keypair.random().publicKey(),
  };
  for (const p of Object.values(d.people) as string[]) await chain.fund(p);
  save(d);

  // 1. Wasm (skip if the recorded hash equals the local file's hash).
  d.wasm ??= {};
  for (const name of ["price_guard", "lifeboat_vault", "lifeboat_factory", "lifeboat_account", "scam_radar"]) {
    // WASM_DIR: deploy the attested GitHub-release builds (release-contracts.yml)
    // instead of local ones, so the on-chain bytes match a verifiable release.
    const file = process.env.WASM_DIR
      ? `${process.env.WASM_DIR}/${readdirSync(process.env.WASM_DIR).find((f) => f.startsWith(`${name.replace(/_/g, "-")}_v`) && f.endsWith(".wasm"))}`
      : `${root}target/wasm32v1-none/release/${name}.wasm`;
    const bytes = new Uint8Array(readFileSync(file));
    const h = createHash("sha256").update(bytes).digest("hex");
    if (d.wasm[name] !== h) {
      await chain.uploadWasm(deployer, bytes);
      // Older accounts and vaults keep running their Wasm; remember it.
      if (d.wasm[name]) {
        d.wasmHistory ??= {};
        d.wasmHistory[name] = [...new Set([...(d.wasmHistory[name] ?? []), d.wasm[name]])];
      }
      d.wasm[name] = h;
      console.log(`✔ uploaded ${name} ${h.slice(0, 12)}…`);
      // A new Wasm invalidates contracts built from it.
      if (name === "price_guard") delete d.priceGuard;
      if (name === "lifeboat_vault") delete d.vault;
      if (name === "lifeboat_factory" || name === "lifeboat_account") delete d.factory;
      if (name === "scam_radar") delete d.radar;
      save(d);
    }
  }
  const wasm = (n: string) => new Uint8Array(Buffer.from(d.wasm[n], "hex"));

  // 2. Price guard.
  if (!d.priceGuard) {
    const r = await chain.deploy(
      deployer,
      wasm("price_guard"),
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
        { asset: usdc, decimals: 7, minSources: 1, sources: [{ type: "Fixed", usd: USD }] },
      ]),
    );
    d.priceGuard = r.id;
    d.txs.deployPriceGuard = link(r.hash);
    delete d.account;
    delete d.decoy;
    save(d);
    console.log(`✔ price-guard ${r.id}`);
  }

  // 3. Vault (owner passkey + offline recovery key).
  if (!d.vault) {
    const r = await chain.deploy(deployer, wasm("lifeboat_vault"), [
      sv.vaultConfig({
        owner: { passkey: passkey.publicKey },
        recoveryKey: recovery.keyHash,
        guardians: guardians.map((g) => g.keyHash),
        recoveryWithGuardian: false,
        heir: d.people.heir,
      }),
    ]);
    d.vault = r.id;
    d.txs.deployVault = link(r.hash);
    delete d.account;
    save(d);
    console.log(`✔ vault ${r.id}`);
  }

  // 4. Factory.
  if (!d.factory) {
    const r = await chain.deploy(deployer, wasm("lifeboat_factory"), [sv.bytes(wasm("lifeboat_account"))]);
    d.factory = r.id;
    d.txs.deployFactory = link(r.hash);
    delete d.account;
    delete d.decoy;
    delete d.radar;
    save(d);
    console.log(`✔ factory ${r.id}`);
  }

  // 4b. Scam radar: advisory, no admin; weights reports by account age and balance.
  if (!d.radar) {
    const r = await chain.deploy(deployer, wasm("scam_radar"), [
      sv.struct({ assets: sv.vec([sv.addr(native), sv.addr(usdc)]), factory: sv.addr(d.factory), price_guard: sv.addr(d.priceGuard) }),
    ]);
    d.radar = r.id;
    d.txs.deployRadar = link(r.hash);
    save(d);
    console.log(`✔ scam radar ${r.id}`);
  }

  // 5. Accounts through the factory, each authorized by its own passkey.
  const viaFactory = async (cfg: sv.Config, key: SoftPasskey, label: string) => {
    const local = deployDigest(chain.passphrase, d.factory, cfg);
    const remote = (await chain.read(deployer.publicKey(), d.factory, "deploy_digest", [sv.config(cfg)])) as Buffer;
    if (Buffer.compare(Buffer.from(local), remote) !== 0) throw new Error("deploy digest mismatch (SDK vs factory)");
    const predicted = (await chain.read(deployer.publicKey(), d.factory, "address_for", [sv.config(cfg)])) as string;
    const r = await chain.invoke(deployer, d.factory, "deploy", [sv.config(cfg), sv.ownerProof({ passkey: key.sign(local) })]);
    const addr = r.returnValue as string;
    if (addr !== predicted) throw new Error(`${label}: deployed at ${addr}, predicted ${predicted}`);
    // The app's pre-funding check: the on-chain config is exactly what was signed.
    const onchain = (await chain.read(deployer.publicKey(), addr, "config")) as any;
    if (onchain.vault !== cfg.vault || onchain.price_guard !== cfg.priceGuard || onchain.guardians.length !== cfg.guardians.length) {
      throw new Error(`${label}: deployed config does not match what the owner signed`);
    }
    console.log(`✔ ${label} ${addr} (config verified before funding)`);
    return { addr, hash: r.hash };
  };

  if (!d.account) {
    const cfg: sv.Config = {
      owners: [{ passkey: passkey.publicKey }, { ed25519: device2.publicKey }],
      guardians: guardians.map((g) => g.keyHash),
      freezeKey: freezeKey.publicKey,
      vault: d.vault,
      heir: d.people.heir,
      priceGuard: d.priceGuard,
      limits: DEFAULT_LIMITS,
    };
    const r = await viaFactory(cfg, passkey, "account");
    d.account = r.addr;
    d.txs.deployAccount = link(r.hash);
    save(d);
    const f = await chain.invoke(deployer, native, "transfer", [sv.addr(deployer.publicKey()), sv.addr(d.account), sv.i128(1_500n * XLM)]);
    d.txs.fundAccount = link(f.hash);
    save(d);
  }

  // 5b. One clock: the vault counts the account's owner activity as its own.
  if (d.vaultLinkedTo !== d.account) {
    const r = await new VaultClient(chain, d.vault, deployer).linkAccount(passkey, d.account);
    d.txs.linkVault = link(r.hash);
    d.vaultLinkedTo = d.account;
    save(d);
    console.log(`✔ vault linked to ${d.account}`);
  }

  if (!d.decoy) {
    const cfg: sv.Config = {
      owners: [{ passkey: decoyPasskey.publicKey }],
      guardians: [decoyGuardian.keyHash],
      freezeKey: null,
      vault: d.people.decoyVault,
      heir: null,
      priceGuard: d.priceGuard,
      // A believable everyday wallet: instant-only for small amounts.
      limits: { ...DEFAULT_LIMITS, instantCap: 50n * USD, contactCap: 50n * USD },
    };
    const r = await viaFactory(cfg, decoyPasskey, "decoy");
    d.decoy = r.addr;
    d.txs.deployDecoy = link(r.hash);
    save(d);
    const f = await chain.invoke(deployer, native, "transfer", [sv.addr(deployer.publicKey()), sv.addr(d.decoy), sv.i128(150n * XLM)]);
    d.txs.fundDecoy = link(f.hash);
    save(d);
  }

  d.updatedAt = new Date().toISOString();
  save(d);
  console.log(`\nDeployments written to deployments/testnet.json`);
  return d;
}

if (import.meta.main) {
  deploy().catch((e) => {
    console.error("deploy failed:", e.message, e.detail ?? "");
    process.exit(1);
  });
}
