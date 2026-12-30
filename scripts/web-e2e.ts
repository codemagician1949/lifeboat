/**
 * Browser end-to-end test of the web app with a REAL WebAuthn passkey
 * (Chrome's virtual authenticator over CDP), against the backend and Stellar
 * testnet. Proves that browser passkey signatures verify on-chain.
 *
 *   onboarding (passkey, vault, factory deploy, decoy, faucet) ->
 *   $2 instant -> $15 queued -> guardian veto with Copilot ->
 *   Yorùbá + Parent mode -> cash-out via SEP-24 anchor -> drill coach ->
 *   guardian joins from a second device -> owner proposes them ->
 *   lost phone: new device + guardian-signed recovery -> owner cancels it ->
 *   lock -> duress PIN opens the decoy and silently freezes the real wallet ->
 *   a recovered phone sets up a new decoy, freeze-only key and duress PIN
 *
 * Needs: the API running (bun run api) and the web app served
 * (WEB_URL, default http://localhost:4173 via `vite preview`).
 * Screenshots go to .lifeboat/screenshots/ (gitignored), so test runs don't
 * add 40 MB of images to git each time. UPDATE_SCREENSHOTS=1 writes them to
 * docs/screenshots/ instead, to refresh the committed ones on purpose.
 */
import { mkdirSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { chromium, type Page } from "playwright-core";
import { fillAnchorForm } from "./lib/anchor-form.ts";

const WEB = process.env.WEB_URL ?? "http://localhost:4173";
const API = process.env.API_URL ?? "http://localhost:8787";
const SHOTS = fileURLToPath(
  new URL(process.env.UPDATE_SCREENSHOTS ? "../docs/screenshots/" : "../.lifeboat/screenshots/", import.meta.url),
);
mkdirSync(SHOTS, { recursive: true });

let n = 0;
const ok = (m: string) => console.log(`  ✔ ${++n}. ${m}`);
const shot = (p: Page, name: string) => p.screenshot({ path: `${SHOTS}${name}.png` });
/** Bottom-nav click that survives drawers still animating closed. */
async function navTo(p: Page, label: string) {
  for (let i = 0; ; i++) {
    try {
      await p.locator("nav button, nav a").filter({ hasText: new RegExp(`^\\s*${label}\\s*\\d*$`) }).first().click({ timeout: 10_000 });
      return;
    } catch (e) {
      if (i >= 3) {
        await p.screenshot({ path: `${SHOTS}_failure.png` }).catch(() => {});
        throw e;
      }
      await p.keyboard.press("Escape").catch(() => {});
      await p.waitForTimeout(1000);
    }
  }
}

const browser = await chromium.launch({ channel: "chrome", headless: process.env.HEADED ? false : true });
const ctx = await browser.newContext({ viewport: { width: 430, height: 900 }, deviceScaleFactor: 2 });
// This test run is ours: label it, so /stats never counts it as outside use. AS_VISITOR=1 skips the
// label to test the visitor path, and is refused against anything but a local API (it would add a fake outside user).
const asVisitor = process.env.AS_VISITOR === "1";
if (asVisitor && !/^http:\/\/(localhost|127\.0\.0\.1)/.test(API)) throw new Error("AS_VISITOR=1 only runs against a local API");
if (!asVisitor) await ctx.addInitScript(() => localStorage.setItem("lifeboat.team", "1"));
type Who = { outside: number; ours: number };
const who = async () => ((await (await fetch(`${API}/stats`)).json()) as { createdBy: Who }).createdBy;
const whoBefore = await who();
const page = await ctx.newPage();
process.on("unhandledRejection", async (e) => {
  console.error(e);
  await page.screenshot({ path: `${SHOTS}_failure.png` }).catch(() => {});
  process.exit(1);
});
page.on("pageerror", (e) => console.error("  page error:", e.message));

// Every request any app page makes (not the anchor's own window), and every CSP refusal.
type Sent = { url: string; body: string; headers: string };
const sent: Sent[] = [];
const cspRefusals: string[] = [];
const webOrigin = new URL(WEB).origin;
const watch = (p: Page) => {
  p.on("request", (r) => {
    if (!/^https?:/.test(r.url()) || r.isNavigationRequest()) return;
    let from = "";
    try {
      from = new URL(r.frame().url()).origin;
    } catch {}
    if (from !== webOrigin && from !== "null") return;
    sent.push({ url: r.url(), body: r.postData() ?? "", headers: JSON.stringify(r.headers()) });
  });
  p.on("console", (m) => {
    if (/Content Security Policy/i.test(m.text()) && !m.text().includes("example.com")) cspRefusals.push(m.text());
  });
};
ctx.on("page", watch);
watch(page);

// A platform authenticator with user verification, like Face ID / Touch ID.
const cdp = await ctx.newCDPSession(page);
await cdp.send("WebAuthn.enable");
await cdp.send("WebAuthn.addVirtualAuthenticator", {
  options: { protocol: "ctap2", transport: "internal", hasResidentKey: true, hasUserVerification: true, isUserVerified: true, automaticPresenceSimulation: true },
});

console.log(`Web e2e: ${WEB} (API ${API})\n`);

// Landing (desktop-sized shot for the README).
await page.setViewportSize({ width: 1440, height: 900 });
await page.goto(WEB);
await page.getByText("Lifeboat adds one.").waitFor();
await page.waitForTimeout(1500);
await shot(page, "landing");
ok("landing page renders");
await page.setViewportSize({ width: 430, height: 900 });

// Onboarding.
await page.goto(`${WEB}/app`);
await page.getByRole("button", { name: /Begin/ }).click();
await page.getByRole("button", { name: /Continue/ }).click(); // $10 cap
const otp = page.locator("input[data-input-otp], input[autocomplete='one-time-code']");
await otp.nth(0).click();
await page.keyboard.type("1234");
await otp.nth(1).click();
await page.keyboard.type("9999");
await shot(page, "onboard-pins");
await page.getByRole("button", { name: /Continue/ }).click();
await page.getByRole("button", { name: /Create my Lifeboat/ }).click();
await page.getByText("Building your Lifeboat").waitFor();
await page.waitForTimeout(2500);
await shot(page, "onboard-building");
{
  // Wait for the Recovery Kit, but fail fast (with the app's own error text)
  // if a deploy step fails, e.g. the relayer's per-IP faucet limit.
  const kit = page.getByText("Your vault's offline key.");
  const err = page.getByTestId("onboard-error");
  const first = await Promise.race([
    kit.waitFor({ timeout: 240_000 }).then(() => "kit"),
    err.waitFor({ timeout: 240_000 }).then(() => "error"),
  ]);
  if (first === "error") {
    await page.screenshot({ path: `${SHOTS}_failure.png` }).catch(() => {});
    throw new Error(`onboarding failed in the app: ${(await err.innerText()).trim()}`);
  }
}
ok("passkey created; vault, Lifeboat and decoy deployed via relayer; faucet funded");
await shot(page, "recovery-kit");
for (const label of ["I wrote it down or printed it", "It is not stored only on this phone", "Nobody else has seen it"]) await page.getByText(label).click();
await page.getByRole("button", { name: /Continue/ }).click();
await page.getByText("Your Lifeboat is live.").waitFor();
await shot(page, "protected");
await page.getByRole("button", { name: /Open my wallet/ }).click();

// Home.
await page.getByText("Protected by Lifeboat").waitFor();
await page.getByText(/XLM ·/).waitFor({ timeout: 60_000 });
await page.waitForTimeout(1500);
await shot(page, "home");
const account = (await page.evaluate(() => JSON.parse(localStorage.getItem("lifeboat.wallet.v1")!).account)) as string;
{
  // Onboarding linked the vault to this Lifeboat, so everyday use keeps the vault's 180-day clock fresh.
  const { Chain } = await import("../packages/sdk/src/index.ts");
  const cfg = (await (await fetch(`${API}/config`)).json()) as { rpcUrl: string; passphrase: string; relayer: string };
  const vault = (await page.evaluate(() => JSON.parse(localStorage.getItem("lifeboat.wallet.v1")!).vault)) as string;
  const linked = await new Chain(cfg.rpcUrl, cfg.passphrase).read(cfg.relayer, vault, "account");
  if (linked !== account) throw new Error(`onboarding didn't link the vault: vault.account() = ${linked}`);
  ok(`onboarding linked the vault to this Lifeboat (vault.account() = ${account.slice(0, 8)}…)`);
}
{
  const w = await who();
  // Onboarding makes two Lifeboats (the wallet and its decoy). "ours" can also grow from other runs
  // in parallel (the indexer sees every factory deploy), so only the direction is checked there.
  const okSplit = asVisitor ? w.outside === whoBefore.outside + 2 : w.outside === whoBefore.outside && w.ours >= whoBefore.ours + 2;
  if (!okSplit) throw new Error(`/stats split after onboarding: before ${JSON.stringify(whoBefore)}, after ${JSON.stringify(w)}`);
  ok(asVisitor ? `/stats: an unmarked visitor's Lifeboat counts as outside (${w.outside})` : `/stats: this test run's Lifeboat counts as ours, not outside (outside still ${w.outside})`);
}
ok(`wallet home loaded for ${account.slice(0, 8)}…`);

// Naira shown at the live market rate (median of two public sources via GET /fx), not a fixed guess.
const fxApi = (await (await fetch(`${API}/fx`)).json()) as { ngnPerUsd: number; source: string };
if (fxApi.source === "fallback") throw new Error("GET /fx could not reach any live rate source");
await page.waitForFunction(() => !document.querySelector("[data-testid=fx-rate]")?.textContent?.includes("approx"), null, { timeout: 15_000 });
const fxShown = Number(((await page.getByTestId("fx-rate").innerText()).split("₦")[1] ?? "").replace(/[^0-9]/g, ""));
if (Math.abs(fxShown - Math.round(fxApi.ngnPerUsd)) > 1) throw new Error(`home shows $1 = ₦${fxShown}, API says ${fxApi.ngnPerUsd}`);
ok(`naira at the live rate: $1 = ₦${fxShown.toLocaleString()} (GET /fx, ${fxApi.source})`);

// $2 instant.
await page.getByRole("button", { name: "Send", exact: true }).first().click();
await page.getByRole("button", { name: "Bob (shop)" }).click();
await page.getByRole("button", { name: "$2", exact: true }).click();
await page.getByText("Goes instantly").waitFor();
await shot(page, "send-instant");
await page.getByRole("button", { name: /Send now/ }).click();
await page.getByText("went to").waitFor({ timeout: 120_000 });
ok("$2 sent instantly, signed by the browser passkey on-chain");
await page.getByRole("button", { name: "Done" }).click();

// Receive: plain C-address and the exchange deposit (muxed W…) address.
await page.getByRole("button", { name: "Receive", exact: true }).first().click();
const plain = (await page.getByTestId("receive-address").innerText()).trim();
await page.getByRole("tab", { name: "Exchange deposit" }).click();
await page.waitForTimeout(300);
const muxed = (await page.getByTestId("receive-address").innerText()).trim();
if (!plain.startsWith("C") || !/^W[A-Z2-7]{68}$/.test(muxed)) throw new Error(`bad receive addresses ${plain} / ${muxed}`);
await shot(page, "receive-exchange-deposit");
await page.mouse.click(200, 40);
await page.getByTestId("receive-address").waitFor({ state: "hidden" });
await page.waitForTimeout(400);
ok("Receive shows the C-address and an exchange deposit W-address");

// $15 waits.
await page.getByRole("button", { name: "Send", exact: true }).first().click();
await page.getByRole("button", { name: "Stranger" }).click();
await page.getByRole("button", { name: "$15", exact: true }).click();
await page.getByText("Waits 24h").first().waitFor();
// Let the previous verdict card finish its exit animation before the screenshot.
await page.getByText("Goes instantly").waitFor({ state: "detached" }).catch(() => {});
await page.waitForTimeout(400);
await shot(page, "send-waits");
await page.getByRole("button", { name: /Queue it/ }).click();
await page.getByText(/Waiting · #/).waitFor({ timeout: 120_000 });
await shot(page, "queued");
ok("$15 queued: waits 24h");
await page.getByRole("button", { name: "Done" }).click();

// Guardian veto with the Copilot.
await navTo(page, "Guardian");
await page.getByText(/Guardian Copilot/).waitFor({ timeout: 60_000 });
await page.waitForTimeout(1200);
await shot(page, "guardian-copilot");
await page.getByRole("button", { name: /Yorùbá/ }).click();
await page.waitForTimeout(1500);
await shot(page, "guardian-copilot-yoruba");
await page.getByRole("button", { name: /^Veto$/ }).first().click();
await page.getByText(/Vetoed #/).waitFor({ timeout: 120_000 });
ok("guardian vetoed with ML-DSA-65 after reading the Copilot");

// Languages + Parent mode.
await navTo(page, "Rules");
await page.getByRole("button", { name: "Yorùbá", exact: true }).click();
await page.getByText("Lifeboat ń dáàbò bò ó").first().waitFor().catch(() => {});
const parentRow = page.locator("div.rounded-xl", { hasText: "Ipò òbí" }).last();
await parentRow.getByRole("switch").click();
await page.locator("nav").getByText("Ilé", { exact: true }).first().click().catch(() => {});
await page.getByText("Ràn mí lọ́wọ́").waitFor({ timeout: 20_000 });
await page.waitForTimeout(800);
await shot(page, "parent-mode-yoruba");
ok("Parent mode in Yorùbá: big text, just Send / Receive / Help");
await page.getByText("Fi gbogbo rẹ̀ hàn").click();
await navTo(page, "Òfin");
await page.getByRole("button", { name: "English", exact: true }).click();
await navTo(page, "Home");
await page.getByText("Protected by Lifeboat").waitFor();

// Cash out through a real SEP-24 anchor (SEP-45 sign-in with the browser passkey).
await page.getByRole("button", { name: /Cash out/ }).click();
await page.locator("input[inputmode=decimal]").last().fill("2");
const popupP = page.waitForEvent("popup");
await page.getByRole("button", { name: /^Cash out$/ }).last().click();
const pop = await popupP;
await fillAnchorForm(pop, "2");
await page.getByText("Paid to the anchor").waitFor({ timeout: 180_000 }).catch(async (e) => {
  await page.screenshot({ path: `${SHOTS}_failure.png` }).catch(() => {});
  await pop.screenshot({ path: `${SHOTS}_failure-popup.png` }).catch(() => {});
  console.error("  page says:", (await page.locator("[role=dialog], [data-vaul-drawer]").last().innerText().catch(() => "")).slice(0, 400));
  throw e;
});
await shot(page, "cash-out");
ok("cash-out: passkey SEP-45 sign-in, anchor form, instant payment to the anchor's muxed address");
await page.getByRole("button", { name: "Done" }).click();

// Deposit from any chain: both source chains offered, and the sheet states its real status.
await page.getByRole("button", { name: /^Any chain$/ }).click();
await page.getByRole("radio", { name: "Base Sepolia" }).waitFor();
await page.getByRole("radio", { name: "Ethereum Sepolia" }).click();
await page.getByText(/sends USDC from Ethereum Sepolia/).waitFor();
const cctpNote = await page.getByTestId("cctp-status").innerText();
if (!/^Verified on testnet/.test(cctpNote)) throw new Error(`CCTP status line for Ethereum Sepolia should say it's verified: ${cctpNote}`);
await shot(page, "any-chain");
ok(`any-chain deposit: Base or Ethereum Sepolia; status shown honestly ("${cctpNote.slice(0, 40)}…")`);
await page.keyboard.press("Escape");
await page.waitForTimeout(600);

// Move an existing wallet in: a throwaway 12-word phrase (SEP-5) signs one sweep in the page.
// "We keep nothing", checked: the phrase and the key it makes never appear in any request the
// page sends, nor in its storage, and the page can't reach servers outside its allowed list.
{
  const { Chain, scval, walletKeyFrom } = await import("../packages/sdk/src/index.ts");
  const cfg = (await (await fetch(`${API}/config`)).json()) as { rpcUrl: string; passphrase: string; assets: { XLM: string } };
  const chain = new Chain(cfg.rpcUrl, cfg.passphrase);
  const phrase = Array.from({ length: 12 }, () => Math.random().toString(36).replace(/[^a-z]/g, "").slice(0, 5) || "lifeboat").join(" ");
  const old = walletKeyFrom(phrase);
  await chain.fund(old.publicKey());
  const xlmOf = async () => BigInt((await chain.read(old.publicKey(), cfg.assets.XLM, "balance", [scval.addr(account)])) as bigint);
  const before = await xlmOf();
  const from = sent.length;
  await page.getByRole("button", { name: /^Move in$/ }).click();
  await page.getByText("Move your wallet in").waitFor();
  await page.getByText(/Not found in this browser|Your key stays in Freighter/).waitFor(); // no extension in headless Chrome
  await page.getByRole("button", { name: /Secret key or recovery phrase/ }).click();
  await page.locator("#movein-secret").fill(phrase);
  await page.getByRole("button", { name: /Check this wallet/ }).click();
  await page.getByTestId("movein-plan").getByText(/9998 moves/).waitFor({ timeout: 30_000 });
  if ((await page.locator("#movein-secret").count()) !== 0) throw new Error("the secret box should be gone once the key is read");
  await shot(page, "move-in");
  await page.getByRole("button", { name: /Move it into my Lifeboat/ }).click();
  await page.getByTestId("movein-done").getByText(/\+9998 XLM/).waitFor({ timeout: 90_000 });
  const gained = (await xlmOf()) - before;
  if (gained !== 9998_0000000n) throw new Error(`Lifeboat should gain 9998 XLM, gained ${gained}`);
  ok("move-in: a 12-word phrase signed a sweep in the page; +9998 XLM landed in the Lifeboat");

  // The secrets, in every form they could leak in.
  const seed = Buffer.from(old.rawSecretKey());
  const secrets = [phrase, encodeURIComponent(phrase), phrase.replaceAll(" ", "+"), old.secret(), seed.toString("hex"), seed.toString("base64"), seed.toString("base64url")];
  const during = sent.slice(from);
  if (during.length === 0) throw new Error("no requests recorded during move-in; the recorder is broken");
  for (const r of during) for (const x of secrets) if (r.url.includes(x) || r.body.includes(x) || r.headers.includes(x)) throw new Error(`secret leaked in a request to ${new URL(r.url).origin}`);
  const hosts = [...new Set(during.map((r) => new URL(r.url).origin))].sort();
  const stored = await page.evaluate(async () => {
    const out: string[] = [JSON.stringify({ ...localStorage }), JSON.stringify({ ...sessionStorage })];
    for (const d of await indexedDB.databases()) {
      if (!d.name) continue;
      const db = await new Promise<IDBDatabase>((res, rej) => {
        const q = indexedDB.open(d.name!);
        q.onsuccess = () => res(q.result);
        q.onerror = () => rej(q.error);
      });
      for (const name of Array.from(db.objectStoreNames)) {
        const all = await new Promise<unknown[]>((res, rej) => {
          const q = db.transaction(name).objectStore(name).getAll();
          q.onsuccess = () => res(q.result);
          q.onerror = () => rej(q.error);
        });
        out.push(JSON.stringify(all, (_k, v) => (v instanceof Uint8Array ? Array.from(v).map((b) => b.toString(16).padStart(2, "0")).join("") : v)));
      }
      db.close();
    }
    return out.join("\n");
  });
  for (const x of secrets) if (stored.includes(x)) throw new Error("secret found in the page's storage");
  ok(`move-in kept nothing: ${during.length} requests (to ${hosts.map((h) => new URL(h).host).join(", ")}) and all browser storage checked; the phrase and key appear nowhere`);
  await page.getByRole("button", { name: "Done" }).click();
  await page.waitForTimeout(600);
}

// Practice drill coach.
await page.getByRole("button", { name: /Phone-theft drill/ }).click();
await page.getByText(/step 1\/3/).waitFor();
await shot(page, "drill");
ok("practice drill coach starts (phone-theft drill)");
await page.getByRole("button", { name: "End drill" }).click();

// Guardian joins from their own device (fresh browser context, passphrase lock).
const gctx = await browser.newContext({ viewport: { width: 430, height: 900 }, deviceScaleFactor: 2, acceptDownloads: true });
const gp = await gctx.newPage();
gp.on("pageerror", (e) => console.error("  guardian page error:", e.message));
await gp.goto(`${WEB}/join?account=${account}`);
await gp.getByText("You've been asked to be a guardian").waitFor();
await gp.getByPlaceholder(/passphrase/i).fill("correct horse battery");
await gp.getByRole("button", { name: /^Use$/ }).click();
await gp.getByText("Send this to the owner").waitFor({ timeout: 60_000 });
const fingerprint = (await gp.evaluate(() => JSON.parse(localStorage.getItem("lifeboat.guardian.v1")!).keyHash)) as string;
const dl = gp.waitForEvent("download");
await gp.getByRole("button", { name: /Download backup/ }).click();
await dl;
await shot(gp, "guardian-join");
await gp.getByRole("button", { name: /Open my guardian inbox/ }).click();
await gp.getByPlaceholder("Passphrase").fill("correct horse battery");
await gp.getByRole("button", { name: /Unlock/ }).click();
await gp.getByText("Not active yet").waitFor({ timeout: 60_000 });
await shot(gp, "guardian-inbox");
ok(`guardian made an ML-DSA-65 key on their own device (${fingerprint.slice(0, 8)}…), encrypted + backed up`);
await gctx.close();

await navTo(page, "Rules");
await page.getByRole("button", { name: /Invite/ }).click();
await page.getByPlaceholder(/fingerprint/).fill(fingerprint);
await page.getByRole("button", { name: /Add \(48h\)/ }).click();
await page.getByText(/Guardian proposed/).waitFor({ timeout: 120_000 });
ok("owner proposed the new guardian on-chain (active after 48h, vetoable)");
await navTo(page, "Home");

// Lost phone: a NEW device asks a guardian to hand the Lifeboat over.
const rctx = await browser.newContext({ viewport: { width: 430, height: 900 }, deviceScaleFactor: 2 });
const rp = await rctx.newPage();
rp.on("pageerror", (e) => console.error("  new-phone page error:", e.message));
const rcdp = await rctx.newCDPSession(rp);
await rcdp.send("WebAuthn.enable");
await rcdp.send("WebAuthn.addVirtualAuthenticator", {
  options: { protocol: "ctap2", transport: "internal", hasResidentKey: true, hasUserVerification: true, isUserVerified: true, automaticPresenceSimulation: true },
});
await rp.goto(`${WEB}/app`);
await rp.getByText("Lost your phone? Recover your Lifeboat").click();
await rp.getByPlaceholder("C…").fill(account);
await rp.getByRole("button", { name: /Make a new passkey/ }).click();
const recovery = (await rp.getByTestId("recovery-code").innerText({ timeout: 60_000 })).trim();
if (!recovery.startsWith(`lifeboat-recover:${account}:p04`)) throw new Error(`unexpected recovery code ${recovery.slice(0, 40)}`);
await shot(rp, "recover-code");
ok("new phone: made a new passkey and a recovery code (public key only)");

await navTo(page, "Guardian");
await page.getByPlaceholder("lifeboat-recover:C…").fill(recovery);
await page.getByRole("button", { name: /Sign recovery with my guardian key/ }).click();
await page.getByText(/Recovery proposed/).waitFor({ timeout: 120_000 });
await rp.getByText(/signed by your guardian/).waitFor({ timeout: 90_000 });
await shot(rp, "recover-waiting");
ok("guardian signed the recovery (ML-DSA-65); the new phone shows the 7-day countdown");

await navTo(page, "Rules");
await page.getByText("A guardian started a recovery of this account").waitFor({ timeout: 60_000 });
await shot(page, "recovery-banner");
await page.getByTestId("owner-proposals").locator("div.rounded-2xl", { hasText: "Recovery: new owner keys" }).getByRole("button", { name: /Cancel/ }).click();
await page.getByText(/cancelled/).waitFor({ timeout: 120_000 });
ok("old phone: red 'recovery started' banner → owner cancels it (guardians can't)");
await rctx.close();
await navTo(page, "Home");

// Duress: lock, enter the duress PIN.
await page.getByRole("button", { name: "Lock", exact: true }).click();
await page.getByText("Enter your PIN").waitFor();
await shot(page, "lock");
for (const d of "9999") await page.getByRole("button", { name: d, exact: true }).click();
await page.getByText("Protected by Lifeboat").waitFor();
const header = await page.locator("header").innerText();
if (header.includes(account.slice(-4))) throw new Error("decoy screen shows the real account");
await page.getByText(/XLM ·/).waitFor({ timeout: 60_000 });
await shot(page, "decoy-home");
ok("duress PIN opened the decoy wallet (real balance, different account)");

let frozen = false;
for (let i = 0; i < 30 && !frozen; i++) {
  await page.waitForTimeout(3000);
  frozen = ((await (await fetch(`${API}/status/${account}`)).json()) as { frozen: boolean }).frozen;
}
if (!frozen) throw new Error("the real wallet was not frozen by the duress PIN");
ok("…and the real Lifeboat was frozen silently by the freeze-only key");

// A recovered phone sets up its duress protection again. (A real recovery
// takes 7 days, so the wallet on this page is marked as recovered: no decoy,
// no freeze-only key. The owner passkey and everything on-chain are real.)
await page.getByRole("button", { name: "Lock", exact: true }).click();
await page.evaluate(() => {
  const w = JSON.parse(localStorage.getItem("lifeboat.wallet.v1")!);
  Object.assign(w, { recovered: true, decoy: "", decoySeed: "", decoyGuardianSeed: "", freezeSeed: "", duressHash: "", recoverySeed: "" });
  localStorage.setItem("lifeboat.wallet.v1", JSON.stringify(w));
});
await page.reload();
await page.getByText("Enter your PIN").waitFor();
// Unlock from a physical keyboard this time (with a typo fixed by Backspace).
await page.keyboard.type("129");
await page.keyboard.press("Backspace");
await page.keyboard.type("34");
await page.getByText("Protected by Lifeboat").waitFor();
ok("PIN typed on a keyboard (digits + Backspace) unlocks the wallet");
await navTo(page, "Rules");
const rearm = page.getByTestId("rearm-duress");
await rearm.locator("input").fill("5555");
await rearm.getByRole("button", { name: /Set up duress PIN/ }).click();
await page.getByTestId("freeze-key-pending").waitFor({ timeout: 180_000 });
await page.getByTestId("owner-proposals").getByText("Change the freeze-only key").waitFor({ timeout: 60_000 });
await page.getByTestId("freeze-key-pending").scrollIntoViewIfNeeded();
await page.waitForTimeout(800);
await shot(page, "rearm-duress");
const rearmed = (await page.evaluate(() => JSON.parse(localStorage.getItem("lifeboat.wallet.v1")!))) as { decoy: string; freezeSeed: string };
if (!rearmed.decoy || !rearmed.freezeSeed) throw new Error("re-arm did not store a decoy and a freeze-only key");
ok("recovered phone: new decoy + duress PIN; its freeze-only key proposed on-chain (48h, vetoable)");

// /proof: the judge-facing page re-checks every claim from the browser.
await page.goto(`${WEB}/proof`);
await page.getByTestId("proof-summary").getByText(/claims check out/).waitFor({ timeout: 180_000 });
const proofFails = await page.getByTestId("proof-fail").count();
const proofPass = await page.getByTestId("proof-pass").count();
await shot(page, "proof");
if (proofPass === 0) throw new Error("/proof checked no claims (the page didn't run its checks)");
if (proofFails) throw new Error(`/proof: ${proofFails} claim(s) failed: ${(await page.getByTestId("proof-fail").allInnerTexts()).join(" | ")}`);
ok(`/proof: ${proofPass} claims checked from the browser against testnet + GitHub, none failed`);

// The browser lock: the page's Content-Security-Policy lists every server it may contact.
{
  const policy = await page.locator('meta[http-equiv="Content-Security-Policy"]').getAttribute("content");
  if (!policy) throw new Error("index.html has no Content-Security-Policy");
  const connect = (policy.split(";").map((d) => d.trim()).find((d) => d.startsWith("connect-src")) ?? "").split(/\s+/).slice(1);
  const allowed = new Set([webOrigin, ...connect.filter((c) => c !== "'self'").map((c) => new URL(c).origin)]);
  const blocked = await page.evaluate(async () => {
    const seen = new Promise<string>((res) => document.addEventListener("securitypolicyviolation", (e) => res(e.violatedDirective), { once: true }));
    try {
      await fetch("https://example.com/?probe=1", { mode: "no-cors" });
      return "sent";
    } catch {
      return await Promise.race([seen, new Promise<string>((r) => setTimeout(() => r("failed without a CSP report"), 3000))]);
    }
  });
  if (!blocked.startsWith("connect-src")) throw new Error(`a request to an unlisted server was not blocked by the policy (${blocked})`);
  const outside = [...new Set(sent.map((r) => new URL(r.url).origin))].filter((o) => !allowed.has(o));
  if (outside.length) throw new Error(`the page contacted servers outside its policy: ${outside.join(", ")}`);
  if (cspRefusals.length) throw new Error(`the policy blocked something the app needed: ${cspRefusals[0]}`);
  const used = [...new Set(sent.map((r) => new URL(r.url).host))].sort();
  ok(`browser lock: the page may only talk to ${connect.length - 1} listed servers; an unlisted one was refused; ${sent.length} requests in this run all stayed on the list (${used.join(", ")})`);
}

await browser.close();
console.log(`\nPASS: ${n} browser checks. Screenshots in ${SHOTS}`);
