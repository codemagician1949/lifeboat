/**
 * Cash-out and top-up through a real SEP-24 anchor, from a Lifeboat.
 *
 *   bun run anchor:e2e
 *
 * Uses the SDF test anchor (testanchor.stellar.org) on testnet. It stands in
 * for a naira anchor: the flow is identical, only the asset differs.
 *
 *  1. SEP-45 sign-in: the Lifeboat (a contract account) signs the anchor's
 *     `web_auth_verify` challenge with Mum's passkey and gets a JWT.
 *  2. Small cash-out: the anchor gives a muxed address (account + memo id);
 *     the Lifeboat pays it instantly (under the instant cap).
 *  3. Big cash-out: same, but the owner queues it. The memo id survives the
 *     wait (the contract stores the M-address). Here the guardian releases
 *     it early; without that it would wait its tier and could be vetoed.
 *  4. Top-up: a SEP-24 deposit to the Lifeboat's C-address.
 *
 * The anchor's interactive page is filled with a headless browser.
 * Results are written to deployments/testnet-anchor.json.
 */
import { Keypair, MuxedAccount, Account } from "@stellar/stellar-sdk";
import { chromium, type Page } from "playwright-core";
import {
  Chain,
  SoftPasskey,
  GuardianKey,
  LifeboatClient,
  ownerSigner,
  anchorInfo,
  sep45Token,
  sep24Start,
  sep24Status,
  type Sep24Tx,
  scval as sv,
  Ed25519Key,
  deployDigest,
  DEFAULT_LIMITS,
} from "../packages/sdk/src/index.ts";
import { loadKeys, fromHex } from "./lib/keys.ts";
import { fillAnchorForm } from "./lib/anchor-form.ts";

const d = await Bun.file("deployments/testnet.json").json();
const chain = new Chain();
const keys = loadKeys();
const passkey = new SoftPasskey(fromHex(keys.ownerPasskey));
const g1 = new GuardianKey(fromHex(keys.guardians[0]!));
const owner = { index: 0, passkey };
const sponsor = Keypair.random();
await chain.fund(sponsor.publicKey());
// The shared demo Lifeboat answers only to the keys that deployed it. A fresh
// clone makes its own keys, so it gets its own Lifeboat from the same factory.
let account: string = d.account;
const g2 = new GuardianKey(fromHex(keys.guardians[1]!));
const shared = ((await chain.read(sponsor.publicKey(), d.account, "config")) as { guardians: Uint8Array[] }).guardians.some((g) =>
  Buffer.from(g).equals(Buffer.from(g1.keyHash)),
);
if (!shared) {
  const cfg: sv.Config = {
    owners: [{ passkey: passkey.publicKey }, { ed25519: new Ed25519Key(fromHex(keys.ownerDevice2)).publicKey }],
    guardians: [g1.keyHash, g2.keyHash],
    freezeKey: new Ed25519Key(fromHex(keys.freezeKey)).publicKey,
    vault: d.vault,
    heir: Keypair.random().publicKey(), // fresh heir => fresh address
    priceGuard: d.priceGuard,
    limits: DEFAULT_LIMITS,
  };
  const dep = await chain.invoke(sponsor, d.factory, "deploy", [
    sv.config(cfg),
    sv.ownerProof({ passkey: passkey.sign(deployDigest(chain.passphrase, d.factory, cfg)) }),
  ]);
  account = dep.returnValue as string;
  await chain.invoke(sponsor, d.assets.XLM, "transfer", [sv.addr(sponsor.publicKey()), sv.addr(account), sv.i128(100n * 10_000_000n)]);
  console.log(`  Fresh local keys: using your own Lifeboat ${account}`);
}
const acct = new LifeboatClient(chain, account, sponsor);
const XLM = d.assets.XLM as string;

const results: { name: string; ok: boolean; detail: string }[] = [];
const out: Record<string, unknown> = { anchor: "testanchor.stellar.org", account: account, at: new Date().toISOString() };
const ok = (name: string, detail = "") => {
  results.push({ name, ok: true, detail });
  console.log(`  ✔ ${name}${detail ? `  ${detail}` : ""}`);
};
const fail = (name: string, detail: string) => {
  results.push({ name, ok: false, detail });
  console.log(`  ✘ ${name}  ${detail}`);
};

async function fill(page: Page, url: string, amount: string) {
  await page.goto(url);
  await fillAnchorForm(page, amount);
}

async function waitFor(a: Awaited<ReturnType<typeof anchorInfo>>, jwt: string, id: string, want: string[], tries = 40): Promise<Sep24Tx> {
  const status = async () => {
    for (let i = 0; ; i++) {
      try {
        return await sep24Status(a, jwt, id);
      } catch (e) {
        if (i >= 4) throw e; // the test anchor drops a connection now and then
        await Bun.sleep(3000);
      }
    }
  };
  let t = await status();
  for (let i = 0; i < tries && !want.includes(t.status); i++) {
    if (t.status === "error") break;
    await Bun.sleep(4000);
    t = await status();
  }
  return t;
}

/** Fill the anchor's form; if the test anchor drops the submit (it stays
 * "incomplete"), fill it once more before giving up. */
async function fillAndWait(page: Page, a: Awaited<ReturnType<typeof anchorInfo>>, jwt: string, url: string, id: string, amount: string, want: string[]) {
  await fill(page, url, amount);
  let t = await waitFor(a, jwt, id, want, 15);
  if (t.status === "incomplete") {
    console.log("    (the test anchor ignored the form; submitting it again)");
    await fill(page, url, amount);
    t = await waitFor(a, jwt, id, want);
  }
  return t;
}

const muxFor = (t: Sep24Tx) => new MuxedAccount(new Account(t.withdraw_anchor_account!, "0"), t.withdraw_memo!).accountId();
const stroops = (s: string) => BigInt(Math.round(Number(s) * 1e7));

console.log(`\nLifeboat × SEP-24 anchor (testnet)\n  account ${account}\n`);
const a = await anchorInfo("testanchor.stellar.org");

// 1. SEP-45 sign-in
const jwt = await sep45Token(a, account, ownerSigner(account, owner), await chain.latestLedger(), chain.passphrase);
jwt.split(".").length === 3 ? ok("SEP-45: Lifeboat signs in to the anchor with the owner's passkey") : fail("SEP-45", "no JWT");

const browser = await chromium.launch({ channel: "chrome", headless: true });
try {
  // 2. Small cash-out, instant
  {
    const w = await sep24Start(a, jwt, "withdraw", "native", account, "5");
    const page = await browser.newPage();
    const t = await fillAndWait(page, a, jwt, w.url, w.id, "5", ["pending_user_transfer_start"]);
    if (t.status !== "pending_user_transfer_start") throw new Error(`small cash-out: anchor stuck at ${t.status}`);
    const mux = muxFor(t);
    const r = await acct.transfer(owner, XLM, mux, stroops(t.amount_in!));
    const done = await waitFor(a, jwt, w.id, ["completed"]);
    out.smallCashOut = { id: w.id, muxed: mux, tx: r.hash, status: done.status };
    done.status === "completed"
      ? ok("Small cash-out: paid the anchor's muxed address instantly; anchor says completed", r.hash)
      : fail("Small cash-out", `anchor status ${done.status}`);
  }

  // 3. Big cash-out, queued, memo id kept, released by the guardian
  {
    const w = await sep24Start(a, jwt, "withdraw", "native", account, "10");
    const page = await browser.newPage();
    const t = await fillAndWait(page, a, jwt, w.url, w.id, "10", ["pending_user_transfer_start"]);
    if (t.status !== "pending_user_transfer_start") throw new Error(`big cash-out: anchor stuck at ${t.status}`);
    const mux = muxFor(t);
    const q = await acct.queue(owner, XLM, mux, stroops(t.amount_in!));
    const id = BigInt(q.returnValue as bigint);
    const stored = (await chain.read(sponsor.publicKey(), account, "muxed_to", [sv.u64(id)])) as string | undefined;
    stored === mux
      ? ok("Big cash-out queues; the contract keeps the anchor's memo id through the wait", q.hash)
      : fail("Big cash-out queue", `stored ${stored} != ${mux}`);
    const still = await sep24Status(a, jwt, w.id);
    still.status === "pending_user_transfer_start"
      ? ok("While queued, nothing has reached the anchor (it can still be vetoed)")
      : fail("Queued cash-out", `anchor already at ${still.status}`);
    const appr = await acct.approve([g1], id);
    const done = await waitFor(a, jwt, w.id, ["completed", "error"]);
    out.bigCashOut = {
      id: w.id,
      muxed: mux,
      queueTx: q.hash,
      approveTx: appr.hash,
      status: done.status,
      anchorMessage: done.message,
      anchorSawTx: done.stellar_transaction_id,
    };
    // What we can prove: the payment landed on the anchor's muxed address and
    // the anchor matched it (memo id) to this withdrawal.
    done.stellar_transaction_id === appr.hash
      ? ok("Guardian releases it early; the anchor matches the payment to this withdrawal by memo id", appr.hash)
      : fail("Big cash-out release", `anchor did not match the payment (status ${done.status})`);
    if (done.status === "completed") ok("Anchor completes the released cash-out");
    else
      console.log(
        `  ! Known anchor-side limit: the test anchor then reports "${done.status}: ${done.message}".\n` +
          `    It completes payments whose top-level operation is the token transfer (step 2), but not one made\n` +
          `    inside a contract call (guardian_approve / execute). See docs/STATUS.md.`,
      );
  }

  // 4. Top-up (deposit) to the contract account
  {
    const before = BigInt((await chain.read(sponsor.publicKey(), XLM, "balance", [sv.addr(account)])) as bigint);
    const dep = await sep24Start(a, jwt, "deposit", "native", account, "5");
    const page = await browser.newPage();
    await fill(page, dep.url, "5");
    const t = await waitFor(a, jwt, dep.id, ["completed"], 45);
    const after = BigInt((await chain.read(sponsor.publicKey(), XLM, "balance", [sv.addr(account)])) as bigint);
    out.topUp = { id: dep.id, status: t.status, received: (after - before).toString(), tx: t.stellar_transaction_id };
    t.status === "completed" && after > before
      ? ok("Top-up: the anchor deposits to the Lifeboat's C-address", t.stellar_transaction_id ?? "")
      : fail("Top-up", `anchor status ${t.status}${t.message ? ` (${t.message})` : ""}; balance change ${after - before}`);
  }
} catch (e) {
  fail("anchor flow", (e as Error).message);
} finally {
  await browser.close();
}

out.results = results;
await Bun.write("deployments/testnet-anchor.json", JSON.stringify(out, null, 2) + "\n");
const passed = results.filter((r) => r.ok).length;
console.log(`\n${passed}/${results.length} passed${passed === results.length ? "  PASS" : "  FAIL"}\n`);
process.exit(passed === results.length ? 0 : 1);
