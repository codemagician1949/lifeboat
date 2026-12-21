/**
 * A live anonymous scam report on testnet: join, then report_anon.
 *
 *   node scripts/zk-report-live.ts            (dry run: sends nothing)
 *   node scripts/zk-report-live.ts --send     (sends the join and the report)
 *
 * Runs under Node: snarkjs (the Semaphore prover) hangs under Bun.
 *
 * 1. Checks the demo Lifeboat can join: born >= 7 days ago (factory
 *    `deployed_at`), holds >= $50, and our guardian key is one of its guardians.
 * 2. Builds the guardian's Semaphore identity (`zkSecret`: derived from its
 *    ML-DSA key, never leaves this machine) and a REAL proof that "a member of
 *    the group, with us in it, reports TARGET".
 * 3. Checks that proof against the deployed radar's `verify_anon` (read-only).
 *    This works before joining, because `verify_anon` is stateless: it proves
 *    the exact proof we will send is accepted by the live verifier.
 * 4. With --send: simulates `join`, sends it, rebuilds the proof against the
 *    group as it now is on-chain, sends `report_anon`, and reads the score.
 *    Writes deployments/testnet-zk-report.json.
 *
 * TARGET is a throwaway testnet key made from a fixed public string, so it is
 * no one's real address.
 */
import { readFileSync, writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { createHash } from "node:crypto";
import { Keypair } from "@stellar/stellar-sdk";
import {
  Chain,
  GuardianKey,
  RadarClient,
  identityCommitment,
  fieldBytes,
  proveAnonReport,
  radarErrorName,
  radarJoinDigest,
  scval as sv,
  zkSecret,
} from "../packages/sdk/src/index.ts";
import { loadKeys, fromHex } from "./lib/keys.ts";

const SEND = process.argv.includes("--send");
const root = fileURLToPath(new URL("../", import.meta.url));
const d = JSON.parse(readFileSync(`${root}deployments/testnet.json`, "utf8"));
const DAY = 86_400;
const MIN_AGE = 7 * DAY;
const JOIN_BALANCE_USD = 50n * 10_000_000n;

const chain = new Chain();
const keys = loadKeys();
const deployer = Keypair.fromSecret(keys.deployer);
const guardian = new GuardianKey(fromHex(keys.guardians[0]!));
const account: string = d.account;
const radar = new RadarClient(chain, d.radar, deployer);
const TARGET = Keypair.fromRawEd25519Seed(createHash("sha256").update("lifeboat-demo-scam-address-v1").digest()).publicKey();
const me = deployer.publicKey();
const read = (contract: string, fn: string, args: Parameters<Chain["read"]>[3] = []) => chain.read(me, contract, fn, args);
const hex = (b: Uint8Array) => Buffer.from(b).toString("hex");

const out: { check: string; ok: boolean; detail: string }[] = [];
const check = (name: string, ok: boolean, detail: string) => {
  out.push({ check: name, ok, detail });
  console.log(`  ${ok ? "✔" : "✘"} ${name}: ${detail}`);
  return ok;
};

console.log(`Anonymous scam report, ${SEND ? "LIVE (sends transactions)" : "dry run (sends nothing)"}`);
console.log(`  account ${account}\n  radar   ${d.radar}\n  target  ${TARGET}\n`);

// ---- 1. eligibility ------------------------------------------------------------
const born = Number((await read(d.factory, "deployed_at", [sv.addr(account)])) as bigint);
const now = Math.floor(Date.now() / 1000);
const eligibleAt = new Date((born + MIN_AGE) * 1000).toISOString();
const oldEnough = check(
  "the Lifeboat is at least 7 days old",
  now - born >= MIN_AGE,
  `born ${new Date(born * 1000).toISOString()}; old enough from ${eligibleAt}`,
);

let usd = 0n;
const parts: string[] = [];
for (const [name, asset] of Object.entries(d.assets ?? {}) as [string, string][]) {
  const bal = BigInt((await read(asset, "balance", [sv.addr(account)])) as bigint);
  if (bal === 0n) continue;
  const v = (await read(d.priceGuard, "usd_value", [sv.addr(asset), sv.i128(bal)])) as bigint | undefined;
  if (v !== undefined && v !== null) usd += BigInt(v);
  parts.push(`${name} ${(Number(bal) / 1e7).toFixed(2)}${v == null ? " (unpriced)" : ""}`);
}
const rich = check(
  "it holds at least $50",
  usd >= JOIN_BALANCE_USD,
  `$${(Number(usd) / 1e7).toFixed(2)} (${parts.join(", ") || "empty"})`,
);

const cfg = (await read(account, "config")) as { guardians: Uint8Array[] };
const ours = hex(guardian.keyHash);
check(
  "our ML-DSA key is one of its guardians",
  cfg.guardians.some((g) => hex(new Uint8Array(g)) === ours),
  `sha256(public key) ${ours.slice(0, 16)}…`,
);

// ---- 2-3. a real proof, checked by the live verifier ----------------------------
const secret = zkSecret(guardian, account);
const commitment = await identityCommitment(secret);
const before = await radar.members();
const joined = before.includes(commitment);
console.log(`  · group has ${before.length} member(s); we are ${joined ? "already in it" : "not in it yet"}`);
const preview = await proveAnonReport(secret, joined ? before : [...before, commitment], TARGET);
check(
  "the deployed radar accepts our proof (verify_anon, read-only)",
  await radar.verifyAnon(TARGET, preview),
  `depth ${preview.depth}, nullifier ${preview.nullifier.slice(0, 12)}…`,
);

// What the contract itself says about joining right now (simulation only).
const expiry = (await chain.latestLedger()) + 500;
const joinArgs = [
  sv.addr(account),
  sv.bytes(fieldBytes(commitment)),
  sv.guardianSig({
    publicKey: guardian.publicKey,
    signature: guardian.signDigest(radarJoinDigest(chain.passphrase, d.radar, account, fieldBytes(commitment), expiry)),
    nonce: 0n,
    expiryLedger: expiry,
  }),
];
let joinSim = "would succeed";
try {
  if (!joined) await chain.read(me, d.radar, "join", joinArgs);
  else joinSim = "already joined";
} catch (e) {
  joinSim = `refused: ${radarErrorName(e) ?? String((e as Error).message ?? e).slice(0, 120)}`;
}
console.log(`  · join, simulated against the contract: ${joinSim}`);

// ---- 4. join and report -------------------------------------------------------
let joinTx: string | undefined;
let reportTx: string | undefined;
let reportCpu: number | undefined;
if (!SEND) {
  console.log(
    oldEnough && rich
      ? "\nDry run done. Eligible now: run again with --send."
      : `\nDry run done. Not eligible yet; run with --send after ${eligibleAt}.`,
  );
} else if (out.every((c) => c.ok)) {
  if (!joined) {
    const j = await radar.join(guardian, account);
    joinTx = j.hash;
    check("join (guardian ML-DSA signature, sent)", true, `member #${String(j.returnValue)}; tx ${j.hash}`);
  }
  const members = await radar.members();
  const proof = await proveAnonReport(secret, members, TARGET);
  const scoreBefore = await radar.score(TARGET);
  const r = await radar.reportAnon(TARGET, proof);
  reportTx = r.hash;
  reportCpu = r.instructions;
  check(
    "report_anon (zero-knowledge proof, sent)",
    true,
    `weight ${String(r.returnValue)}; ${r.instructions.toLocaleString()} CPU instructions; tx ${r.hash}`,
  );
  const scoreAfter = await radar.score(TARGET);
  check(
    "the target's anonymous report count went up",
    scoreAfter.anonymous === scoreBefore.anonymous + 1,
    `${scoreBefore.anonymous} → ${scoreAfter.anonymous}`,
  );
  let again = "";
  try {
    await chain.read(me, d.radar, "report_anon", [
      sv.addr(TARGET),
      sv.u32(proof.depth),
      sv.bytes(fromHex(proof.root)),
      sv.bytes(fromHex(proof.nullifier)),
      sv.bytes(fromHex(proof.a)),
      sv.bytes(fromHex(proof.b)),
      sv.bytes(fromHex(proof.c)),
    ]);
  } catch (e) {
    again = String((e as Error).message ?? e);
  }
  check("the same member can't report the same address twice", again !== "", again ? "refused (nullifier used)" : "was accepted!");
}

const ok = out.every((c) => c.ok);
if (SEND) {
  writeFileSync(
    `${root}deployments/testnet-zk-report.json`,
    JSON.stringify(
      {
        radar: d.radar,
        account,
        target: TARGET,
        ranAt: new Date().toISOString(),
        joinTx: joinTx && `https://stellar.expert/explorer/testnet/tx/${joinTx}`,
        reportTx: reportTx && `https://stellar.expert/explorer/testnet/tx/${reportTx}`,
        reportCpuInstructions: reportCpu,
        note: "The report transaction is submitted by the deployer key, not the guardian. In the app it goes through the relayer, so the submitter names no one.",
        checks: out,
        ok,
      },
      null,
      2,
    ) + "\n",
  );
}
console.log(`\n${ok ? "PASS" : "NOT YET"}: ${out.filter((c) => c.ok).length}/${out.length}`);
process.exit(ok ? 0 : 1);
