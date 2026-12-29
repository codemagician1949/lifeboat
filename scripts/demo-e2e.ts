/**
 * Replays every demo scene on Stellar testnet through @lifeboat/sdk and
 * saves the transaction hashes to deployments/testnet-demo.json.
 *
 * Each run is self-contained and repeatable:
 *   - a fresh sponsor account is funded by friendbot (pays fees, never holds user keys);
 *   - a fresh "Mum" Lifeboat is deployed through the factory (her passkey signs the config);
 *   - every scene runs against it and is checked; a wrong outcome fails the run.
 *
 * Run: bun run demo:e2e        (needs `bun run deploy` once; uses deployments/testnet.json)
 */
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { Keypair } from "@stellar/stellar-sdk";
import {
  Chain,
  GuardianKey,
  SoftPasskey,
  Ed25519Key,
  LifeboatClient,
  VaultClient,
  contractErrorName,
  deployDigest,
  scval as sv,
  DEFAULT_LIMITS,
  USD,
  type InvokeResult,
  type OwnerKeyHandle,
} from "../packages/sdk/src/index.ts";
import { loadKeys, fromHex } from "./lib/keys.ts";
import { createHash } from "node:crypto";

const root = fileURLToPath(new URL("../", import.meta.url));
const OUT = `${root}deployments/testnet-demo.json`;
const EXPLORER = "https://stellar.expert/explorer/testnet/tx/";

type Scene = { scene: string; result: "PASS" | "FAIL"; tx?: string; link?: string; instructions?: number; note?: string };
const scenes: Scene[] = [];
const ok = (scene: string, r?: InvokeResult, note?: string) => {
  scenes.push({ scene, result: "PASS", tx: r?.hash, link: r ? EXPLORER + r.hash : undefined, instructions: r?.instructions, note });
  console.log(`  ✔ ${scene}${note ? `: ${note}` : ""}${r ? `\n      ${EXPLORER}${r.hash}` : ""}`);
};
function check(cond: unknown, scene: string, msg: string): asserts cond {
  if (!cond) {
    scenes.push({ scene, result: "FAIL", note: msg });
    throw new Error(`${scene}: ${msg}`);
  }
}
/** The call must be refused by the contract with exactly `code`. */
async function refused(scene: string, p: Promise<unknown>, code: string) {
  try {
    await p;
  } catch (e) {
    const got = contractErrorName(e);
    check(got === code, scene, `expected ${code}, got ${got ?? (e as Error).message.slice(0, 200)}`);
    ok(scene, undefined, `refused by the contract with ${code} (simulation; nothing submitted)`);
    return;
  }
  check(false, scene, `expected ${code}, but the call went through`);
}

const fmt = (stroops: bigint) => (Number(stroops) / 1e7).toFixed(2);

export async function demo(chain = new Chain()) {
  const started = Date.now();
  const d = JSON.parse(readFileSync(`${root}deployments/testnet.json`, "utf8"));
  const keys = loadKeys();
  const XLM: string = d.assets.XLM;
  const passkey = new SoftPasskey(fromHex(keys.ownerPasskey));
  const owner: OwnerKeyHandle = { index: 0, passkey };
  const device2 = new Ed25519Key(fromHex(keys.ownerDevice2));
  const freezeKey = new Ed25519Key(fromHex(keys.freezeKey));
  const g1 = new GuardianKey(fromHex(keys.guardians[0]!));
  const g2 = new GuardianKey(fromHex(keys.guardians[1]!));
  const recovery = new GuardianKey(fromHex(keys.vaultRecovery));
  const decoyPasskey = new SoftPasskey(fromHex(keys.decoyPasskey));

  console.log("Lifeboat end-to-end demo on Stellar testnet\n");

  // 0. A fresh sponsor (fee payer). It holds no user keys.
  const sponsor = Keypair.random();
  await chain.fund(sponsor.publicKey());
  const balance = async (who: string) => BigInt((await chain.read(sponsor.publicKey(), XLM, "balance", [sv.addr(who)])) as bigint);
  const price = BigInt((await chain.read(sponsor.publicKey(), d.priceGuard, "price", [sv.addr(XLM)])) as bigint);
  check(price > 0n, "oracle", "price guard returned no XLM price");
  const xlmFor = (usd: bigint) => (usd * 10_000_000n * 10_000_000n) / price / 10_000_000n; // stroops of XLM worth `usd` (7dp)
  console.log(`  XLM/USD from the price guard (Reflector + RedStone median): $${(Number(price) / 1e7).toFixed(4)}\n`);

  // The shared demo vault and decoy belong to the keys that deployed them. A
  // fresh clone makes its own keys (scripts/lib/keys.ts), so it deploys its own
  // vault and decoy from the same attested Wasm instead of failing auth.
  let vaultId: string = d.vault;
  let decoyId: string = d.decoy;
  const shared = ((await chain.read(sponsor.publicKey(), d.account, "config")) as { guardians: Uint8Array[] }).guardians.some((g) =>
    Buffer.from(g).equals(Buffer.from(g1.keyHash)),
  );
  if (!shared) {
    console.log("  Fresh local keys: deploying your own vault and decoy (same Wasm as the shared ones)");
    const v = await chain.deploy(sponsor, fromHex(d.wasm.lifeboat_vault), [
      sv.vaultConfig({
        owner: { passkey: passkey.publicKey },
        recoveryKey: recovery.keyHash,
        guardians: [g1.keyHash, g2.keyHash],
        recoveryWithGuardian: false,
        heir: d.people.heir,
      }),
    ]);
    vaultId = v.id;
    const decoyGuardian = new GuardianKey(new Uint8Array(createHash("sha256").update(keys.decoyPasskey + ":decoy-guardian").digest()));
    const decoyCfg: sv.Config = {
      owners: [{ passkey: decoyPasskey.publicKey }],
      guardians: [decoyGuardian.keyHash],
      freezeKey: null,
      vault: d.people.decoyVault,
      heir: null,
      priceGuard: d.priceGuard,
      limits: { ...DEFAULT_LIMITS, instantCap: 50n * USD, contactCap: 50n * USD },
    };
    decoyId = (await chain.read(sponsor.publicKey(), d.factory, "address_for", [sv.config(decoyCfg)])) as string;
    const exists = await chain.read(sponsor.publicKey(), decoyId, "config").then(
      () => true,
      () => false,
    );
    if (!exists) {
      const dd = deployDigest(chain.passphrase, d.factory, decoyCfg);
      await chain.invoke(sponsor, d.factory, "deploy", [sv.config(decoyCfg), sv.ownerProof({ passkey: decoyPasskey.sign(dd) })]);
      await chain.invoke(sponsor, XLM, "transfer", [sv.addr(sponsor.publicKey()), sv.addr(decoyId), sv.i128(150n * 10_000_000n)]);
    }
    console.log(`  vault ${vaultId}\n  decoy ${decoyId}${exists ? " (yours, from an earlier run)" : ""}\n`);
  }

  // 1. Mum's Lifeboat: deployed by the factory, authorized by her passkey.
  const heir = Keypair.random().publicKey(); // fresh heir => fresh deterministic address
  const cfg: sv.Config = {
    owners: [{ passkey: passkey.publicKey }, { ed25519: device2.publicKey }],
    guardians: [g1.keyHash, g2.keyHash],
    freezeKey: freezeKey.publicKey,
    vault: vaultId,
    heir,
    priceGuard: d.priceGuard,
    limits: DEFAULT_LIMITS,
  };
  const digest = deployDigest(chain.passphrase, d.factory, cfg);
  const predicted = (await chain.read(sponsor.publicKey(), d.factory, "address_for", [sv.config(cfg)])) as string;
  const dep = await chain.invoke(sponsor, d.factory, "deploy", [sv.config(cfg), sv.ownerProof({ passkey: passkey.sign(digest) })]);
  check(dep.returnValue === predicted, "deploy", "factory deployed at an unexpected address");
  const acct = new LifeboatClient(chain, predicted, sponsor);
  const onchain = (await acct.config()) as any;
  check(onchain.vault === vaultId && onchain.guardians.length === 2, "deploy", "on-chain config differs from what Mum signed");
  ok("Onboard: factory deploys Mum's Lifeboat from her passkey-signed config", dep, predicted);

  const fundAmt = xlmFor(260n * USD) + 60n * 10_000_000n;
  const fund = await chain.invoke(sponsor, XLM, "transfer", [sv.addr(sponsor.publicKey()), sv.addr(acct.id), sv.i128(fundAmt)]);
  ok("Receive: Tunde tops up Mum's Lifeboat", fund, `${fmt(fundAmt)} XLM (~$260)`);

  // 2. Coffee: small payments are instant.
  const coffee = xlmFor(5n * USD);
  const sim = await acct.simulateTransfer(owner, XLM, d.people.bob, coffee);
  check(sim.instant, "coffee", `simulation said it would wait: ${sim.reason}`);
  ok("Coffee ($5) is instant", await acct.transfer(owner, XLM, d.people.bob, coffee));

  // 3. Phone thief: a big instant transfer is refused; it can only be queued.
  const big = xlmFor(150n * USD);
  const bigSim = await acct.simulateTransfer(owner, XLM, d.people.robber, big);
  check(!bigSim.instant && bigSim.reason === "OverInstantCap", "thief", `expected OverInstantCap, got ${bigSim.reason}`);
  await refused("Thief tries $150 instantly", acct.transfer(owner, XLM, d.people.robber, big), "OverInstantCap");
  const q = await acct.queue(owner, XLM, d.people.robber, big);
  const qid = BigInt(q.returnValue as bigint);
  const t = await acct.getTransfer(qid);
  check(Number(t.executable_after - t.created_at) === 86_400, "thief", "a $150 transfer should wait 24h");
  ok("…so it is queued and waits 24h", q, `transfer #${qid}`);
  await refused("Nobody can execute it early", acct.execute(qid), "TooEarly");

  // 4. Guardian veto (ML-DSA-65).
  const veto = await acct.veto(g1, qid);
  check((await acct.getTransfer(qid)).status[0] === "Vetoed", "veto", "transfer not marked vetoed");
  ok("Tunde (guardian) vetoes it with ML-DSA-65", veto, `${veto.instructions.toLocaleString()} CPU instructions`);

  // 5. Thief tries to add himself as a contact: waits 24h, guardian vetoes.
  const prop = await acct.propose(owner, { type: "AddContact", contact: d.people.robber });
  const pid = BigInt(prop.returnValue as bigint);
  ok("Thief proposes himself as a contact: waits 24h", prop, `proposal #${pid}`);
  await refused("…and cannot apply it early", acct.apply(pid), "TooEarly");
  ok("Guardian vetoes the contact proposal", await acct.vetoProposal(g2, pid));

  // 6. Tighten instantly.
  const tight = await acct.tighten(owner, { ...DEFAULT_LIMITS, instantCap: 50n * USD });
  const st = await acct.status();
  check(st.instant_left <= 50n * USD, "tighten", "instant cap did not drop");
  ok("Tighten instantly: instant cap $100 → $50", tight);
  await refused("Loosening is never instant", acct.tighten(owner, DEFAULT_LIMITS), "NotTightening");

  // 7. Urgent rent: queued, released early by a guardian, unchanged.
  const rent = xlmFor(120n * USD);
  const rq = await acct.queue(owner, XLM, d.people.landlord, rent);
  const rid = BigInt(rq.returnValue as bigint);
  const before = await balance(d.people.landlord);
  const appr = await acct.approve([g1], rid);
  check((await balance(d.people.landlord)) - before === rent, "approve", "landlord did not receive the exact amount");
  ok("Urgent rent ($120): guardian releases it early, same recipient and amount", appr);

  // 8. One chance: the duress PIN opens the decoy (real money), freeze fires silently.
  const decoy = new LifeboatClient(chain, decoyId, sponsor);
  const decoyPay = xlmFor(2n * USD);
  const dp = await decoy.transfer({ index: 0, passkey: decoyPasskey }, XLM, d.people.robber, decoyPay);
  ok("Duress PIN: the decoy wallet really pays the robber a small amount", dp, `${fmt(decoyPay)} XLM`);
  // Before the freeze: the thief left an allowance and a vault swap behind.
  const spender = Keypair.random().publicKey();
  const allowAmt = xlmFor(20n * USD);
  const apv = await acct.approveSpender(owner, XLM, spender, allowAmt, (await chain.latestLedger()) + 5_000);
  check((await acct.allowanceOf(XLM, spender)) === allowAmt, "allowance", "allowance not set");
  ok("Thief gives a spender a $20 allowance (counted in full against the instant cap)", apv);
  const swap = await acct.propose(owner, { type: "SetVault", vault: d.people.robber });
  const swapId = BigInt(swap.returnValue as bigint);
  ok("…and proposes swapping the vault to his own address (waits 48h)", swap, `proposal #${swapId}`);
  const fz = await acct.freezeWithKey(freezeKey);
  check((await acct.status()).frozen, "freeze", "account not frozen");
  ok("…while the freeze-only key silently freezes the real Lifeboat", fz);
  check((await acct.allowanceOf(XLM, spender)) === 0n, "allowance", "freeze did not revoke the allowance");
  ok("The freeze revoked the allowance: the spender can draw nothing", undefined, "allowance 20 → 0");
  await refused("Frozen: even a coffee is refused", acct.transfer(owner, XLM, d.people.bob, coffee), "Frozen");
  // keep the decoy's balance believable for the next run
  await chain.invoke(sponsor, XLM, "transfer", [sv.addr(sponsor.publicKey()), sv.addr(decoyId), sv.i128(decoyPay)]);

  // 9. Rescue: everything goes to the committed vault, nowhere else.
  const held = await balance(acct.id);
  const vBefore = await balance(vaultId);
  const res = await acct.rescue(g1, [XLM]);
  check((await balance(acct.id)) === 0n && (await balance(vaultId)) - vBefore === held, "rescue", "rescue did not move the full balance to the vault");
  ok("Guardian rescues everything to Mum's vault (the only place it can go)", res, `${fmt(held)} XLM`);

  // 10. The vault needs two keys: offline recovery key + Mum's passkey.
  const vault = new VaultClient(chain, vaultId, sponsor);
  const back = held > 10_000_000n ? held - 10_000_000n : held;
  const w = await vault.withdraw(recovery, passkey, XLM, acct.id, back);
  check((await balance(acct.id)) === back, "vault", "vault withdrawal did not arrive");
  ok("Vault withdrawal with two keys (recovery key + passkey) back to Mum's Lifeboat", w, `${fmt(back)} XLM`);

  // 10b. One clock: once linked, the vault counts Mum's everyday Lifeboat use as activity.
  await refused("The vault won't link an account that doesn't name it (the decoy)", vault.linkAccount(passkey, decoyId), "NotThisVault");
  const ln = await vault.linkAccount(passkey, acct.id);
  check((await vault.linkedAccount()) === acct.id, "link", "the vault isn't linked to Mum's Lifeboat");
  ok("Mum links her vault to her Lifeboat: everyday use now keeps the vault's 180-day clock fresh", ln);

  // 11. Unfreeze needs owner + guardian; then early approval is blocked for 24h.
  ok("Unfreeze: Mum's passkey plus a guardian", await acct.unfreeze(g2, owner));
  check(await acct.isStale(swapId), "stale", "the pre-freeze vault swap should be void");
  ok("The thief's pre-freeze vault swap is void after the unfreeze; anyone can clear it", await acct.dropStale(swapId), `proposal #${swapId}`);
  const q2 = await acct.queue(owner, XLM, d.people.landlord, xlmFor(80n * USD));
  const q2id = BigInt(q2.returnValue as bigint);
  await refused("Forced unfreeze, then 'approve it now!': blocked for 24h", acct.approve([g1], q2id), "EarlyApprovalBlocked");
  ok("Mum cancels the pressured transfer", await acct.cancel(owner, q2id));
  {
    // That cancel was an account action, ledgers after the link: the vault's clock followed it.
    const acctLast = BigInt((await acct.status()).last_owner_activity);
    const [vLast, vOwn] = [BigInt(await vault.lastActivity()), BigInt(await vault.ownActivity())];
    check(vLast === acctLast && acctLast > vOwn, "link", `vault clock ${vLast} (own ${vOwn}) should follow the account's ${acctLast}`);
    ok("…and it did: Mum's later account actions moved the vault's clock without touching the vault", undefined, `account ${acctLast} = vault ${vLast} > vault's own ${vOwn}`);
  }

  // 12. A stranger's guardian key can do nothing.
  const stranger = new GuardianKey(new Uint8Array(createHash("sha256").update("stranger").digest()));
  await refused("A key that isn't a guardian cannot rescue", acct.rescue(stranger, [XLM]), "UnknownGuardian");

  const out = {
    network: "testnet",
    ranAt: new Date().toISOString(),
    seconds: Math.round((Date.now() - started) / 1000),
    account: acct.id,
    vault: vaultId,
    decoy: decoyId,
    xlmUsd: (Number(price) / 1e7).toFixed(6),
    scenes,
  };
  writeFileSync(OUT, JSON.stringify(out, null, 2) + "\n");
  return out;
}

if (import.meta.main) {
  if (!existsSync(`${root}deployments/testnet.json`)) {
    console.error("Run `bun run deploy` first.");
    process.exit(1);
  }
  demo()
    .then((o) => {
      console.log(`\nPASS: ${o.scenes.length} scenes on testnet in ${o.seconds}s. Hashes in deployments/testnet-demo.json`);
    })
    .catch((e) => {
      const passed = scenes.filter((s) => s.result === "PASS").length;
      console.error(`\nFAIL after ${passed} scenes: ${e.message}`, e.detail ?? "");
      process.exit(1);
    });
}
