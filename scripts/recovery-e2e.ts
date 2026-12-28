/**
 * Owner recovery after a lost phone, on testnet, through the real CLI
 * (bun run recovery:e2e):
 *   1. a fresh Lifeboat with one ML-DSA guardian (made by `lifeboat keygen`);
 *   2. the owner's "new phone" makes a new key and a recovery code;
 *   3. the guardian runs `lifeboat recover` → a Recovery proposal waits 7 days;
 *   4. the guardian can't veto a recovery (only the owner can stop it) and
 *      nobody can apply it early;
 *   5. the same proposal through the air-gapped path (request → sign → submit);
 *   6. the owner's old key cancels both ("this isn't me");
 *   7. the vault, when the robber kept the phone: the owner's passkey is gone
 *      for good, and a vault set up with "recovery key + one guardian"
 *      (the app's default) and linked to its Lifeboat is emptied into that
 *      Lifeboat with the Recovery Kit and a guardian; a guardian alone is
 *      refused, and so is kit + guardian paying anyone else (v0.3.1);
 *   8. a vault without that path (the old default) refuses the same, so its
 *      money would be stuck: this is why the app now turns the path on.
 * The 7-day apply itself is covered by Rust tests (`recovery_*`), since a
 * testnet run can't wait 7 days.
 */
import { spawnSync } from "node:child_process";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Keypair } from "@stellar/stellar-sdk";
import { createHash } from "node:crypto";
import { Chain, GuardianKey, SoftPasskey, USD, VaultClient, contractErrorName, protect, recoveryCode, parseRecoveryCode, scval as sv } from "../packages/sdk/src/index.ts";
import d from "../deployments/testnet.json" with { type: "json" };

let n = 0;
const ok = (m: string) => console.log(`  ✔ ${++n}. ${m}`);
function check(c: unknown, m: string): asserts c {
  if (!c) throw new Error(m);
}
const work = mkdtempSync(join(tmpdir(), "lifeboat-recovery-"));
const cliEnv = { ...process.env };
function run(...args: string[]) {
  return spawnSync("bun", ["run", "packages/cli/src/index.ts", ...args], { encoding: "utf8", env: cliEnv });
}
function cli(...args: string[]): string {
  const r = run(...args);
  if (r.status !== 0) throw new Error(`lifeboat ${args[0]} failed: ${r.stderr || r.stdout}`);
  return r.stdout;
}
async function refused(p: Promise<unknown>, want: string) {
  try {
    await p;
  } catch (e) {
    const name = contractErrorName(e);
    check(name === want, `expected ${want}, got ${name ?? (e as Error).message}`);
    return;
  }
  throw new Error(`expected ${want}, but it succeeded`);
}

console.log("Owner recovery after a lost phone, on testnet\n");
const chain = new Chain();
const fee = Keypair.random();
await chain.fund(fee.publicKey());
cliEnv.LIFEBOAT_SUBMITTER = fee.secret();

const keyfile = join(work, "guardian.key");
cli("keygen", keyfile);
const keyHash = cli("whoami", keyfile).trim();
const oldPhone = Keypair.random();
await chain.fund(oldPhone.publicKey());
const lb = await protect({
  chain,
  submitter: oldPhone,
  owner: oldPhone,
  factory: d.factory,
  priceGuard: d.priceGuard,
  guardians: [new Uint8Array(Buffer.from(keyHash, "hex"))],
  vault: d.vault,
  limits: { instantCap: 5n * USD, contactCap: 5n * USD },
});
ok(`fresh Lifeboat ${lb.client.id.slice(0, 8)}… owned by the "old phone", guardian ${keyHash.slice(0, 10)}…`);

const newPhone = Keypair.random();
const code = recoveryCode({ account: lb.client.id, owners: [{ ed25519: newPhone.rawPublicKey() }] });
check(parseRecoveryCode(code).account === lb.client.id, "recovery code round trip");
ok(`new phone: recovery code (${code.length} chars, one QR)`);

const out = cli("recover", keyfile, code);
const id = BigInt(out.match(/#(\d+)/)?.[1] ?? "x");
const pend = (await lb.client.adminPending()) as { id: bigint; change: [string, unknown]; status: [string] }[];
const p = pend.find((x) => BigInt(x.id) === id);
check(p && p.change[0] === "Recovery" && p.status[0] === "Pending", `no pending Recovery proposal #${id}`);
ok(`guardian: lifeboat recover → proposal #${id} (Recovery, applies in 7 days) ${out.match(/tx\/(\w+)/)?.[1]?.slice(0, 10)}…`);

const veto = run("veto-proposal", keyfile, lb.client.id, id.toString());
check(veto.status !== 0 && /WrongProposer/.test(veto.stderr), `guardian veto of a recovery should be refused: ${veto.stderr || veto.stdout}`);
await refused(lb.client.apply(id), "TooEarly");
ok("a guardian can't veto a recovery (WrongProposer), and nobody can apply it early (TooEarly)");

const reqOut = cli("request", lb.client.id, "recover", code, "--guardian", keyHash);
const request = reqOut.split("\n").find((l) => l.trim().startsWith("lifeboat:"))!.trim();
const signed = cli("sign", keyfile, request, "--parts");
check(/RECOVER/.test(signed), "offline signer should show what it is signing");
const parts = signed.split("\n").filter((l) => l.startsWith("LB1:"));
const sub = cli("submit", ...parts.reverse());
const pend2 = (await lb.client.adminPending()) as { id: bigint; change: [string]; status: [string] }[];
const id2 = pend2.filter((x) => x.change[0] === "Recovery" && x.status[0] === "Pending").map((x) => BigInt(x.id)).find((x) => x !== id);
check(id2 != null, "the air-gapped recovery proposal is missing");
ok(`air-gapped: request → sign (${parts.length} QR parts) → submit → proposal #${id2} ${sub.match(/tx\/(\w+)/)?.[1]?.slice(0, 10)}…`);

const c1 = await lb.client.cancelProposal(lb.owner, id);
await lb.client.cancelProposal(lb.owner, id2!);
const after = (await lb.client.adminPending()) as { id: bigint; status: [string] }[];
check(!after.some((x) => [id, id2].includes(BigInt(x.id)) && x.status[0] === "Pending"), "proposals still pending after cancel");
ok(`old phone: "this isn't me" → both recoveries cancelled ${c1.hash.slice(0, 10)}…`);

// ---- the vault, when the robber kept the phone ----------------------------------------------
const XLM = d.assets.XLM as string;
const recoveryKit = new GuardianKey(new Uint8Array(createHash("sha256").update(`${work}:recovery-kit`).digest()));
const tunde = new GuardianKey(new Uint8Array(createHash("sha256").update(`${work}:guardian`).digest()));
const lostPasskey = new SoftPasskey(new Uint8Array(createHash("sha256").update(`${work}:lost-passkey`).digest())); // on the stolen phone: used once at setup (link), never again
const vaultBal = async (id: string) => BigInt((await chain.read(fee.publicKey(), XLM, "balance", [sv.addr(id)])) as bigint);
async function makeVault(recoveryWithGuardian: boolean) {
  const v = await chain.deploy(fee, new Uint8Array(Buffer.from(d.wasm.lifeboat_vault, "hex")), [
    sv.vaultConfig({ owner: { passkey: lostPasskey.publicKey }, recoveryKey: recoveryKit.keyHash, guardians: [tunde.keyHash], recoveryWithGuardian, heir: null }),
  ]);
  await chain.invoke(fee, XLM, "transfer", [sv.addr(fee.publicKey()), sv.addr(v.id), sv.i128(3_0000000n)]);
  return new VaultClient(chain, v.id, fee);
}

const vault = await makeVault(true);
check((await vaultBal(vault.id)) === 3_0000000n, "the vault should hold the rescued 3 XLM");
// Setup, as the app does it: a Lifeboat that names this vault, linked with the owner's passkey.
const home = await protect({ chain, submitter: oldPhone, owner: oldPhone, factory: d.factory, priceGuard: d.priceGuard, guardians: [tunde.keyHash], vault: vault.id, limits: { instantCap: 5n * USD, contactCap: 5n * USD } });
await vault.linkAccount(lostPasskey, home.client.id);
// The phone is gone from here on.
await refused(vault.withdrawWithGuardian(tunde, tunde, XLM, fee.publicKey(), 3_0000000n), "UnknownGuardian");
await refused(vault.withdrawWithGuardian(recoveryKit, tunde, XLM, fee.publicKey(), 3_0000000n), "NotAllowed");
const before = await vaultBal(home.client.id);
const w = await vault.withdrawWithGuardian(recoveryKit, tunde, XLM, home.client.id, 3_0000000n);
check((await vaultBal(vault.id)) === 0n && (await vaultBal(home.client.id)) - before === 3_0000000n, "the vault should be empty and the Lifeboat 3 XLM richer");
ok(`vault, passkey gone: a guardian alone is refused (UnknownGuardian); kit + guardian paying anyone else is refused (NotAllowed); kit + guardian move 3 XLM into the linked Lifeboat ${w.hash.slice(0, 10)}…`);

const oldVault = await makeVault(false);
await refused(oldVault.withdrawWithGuardian(recoveryKit, tunde, XLM, lb.client.id, 3_0000000n), "NotAllowed");
ok("a vault without that path refuses Recovery Kit + guardian (NotAllowed): its money would be stuck, so the app now sets the path up");

console.log(`\nPASS: ${n} checks`);
