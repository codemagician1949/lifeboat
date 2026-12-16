/**
 * Browser end-to-end test of the web app with a REAL WebAuthn passkey
 * (Chrome's virtual authenticator over CDP), against the backend and Stellar
 * testnet. Proves that browser passkey signatures verify on-chain.
 *
 *   onboarding (passkey, vault, factory deploy, decoy, faucet) ->
 *   $2 instant -> $15 queued -> guardian veto with Copilot ->
 *   Yorùbá + Parent mode -> cash-out via SEP-24 anchor -> drill coach ->
 *   guardian joins from a second device -> owner proposes them ->
 *   lock -> duress PIN opens the decoy and silently freezes the real wallet
 *
 * Needs: the API running (bun run api) and the web app served
 * (WEB_URL, default http://localhost:4173 via `vite preview`).
 * Screenshots go to docs/screenshots/.
 */
import { mkdirSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { chromium, type Page } from "playwright-core";

const WEB = process.env.WEB_URL ?? "http://localhost:4173";
const API = process.env.API_URL ?? "http://localhost:8787";
const SHOTS = fileURLToPath(new URL("../docs/screenshots/", import.meta.url));
mkdirSync(SHOTS, { recursive: true });

let n = 0;
const ok = (m: string) => console.log(`  ✔ ${++n}. ${m}`);
const shot = (p: Page, name: string) => p.screenshot({ path: `${SHOTS}${name}.png` });

const browser = await chromium.launch({ channel: "chrome", headless: process.env.HEADED ? false : true });
const ctx = await browser.newContext({ viewport: { width: 430, height: 900 }, deviceScaleFactor: 2 });
const page = await ctx.newPage();
process.on("unhandledRejection", async (e) => {
  console.error(e);
  await page.screenshot({ path: "docs/screenshots/_failure.png" }).catch(() => {});
  process.exit(1);
});
page.on("pageerror", (e) => console.error("  page error:", e.message));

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
await page.getByText("Your vault's offline key.").waitFor({ timeout: 240_000 });
ok("passkey created; vault, Lifeboat and decoy deployed via relayer; faucet funded");
await shot(page, "recovery-kit");
for (const label of ["I wrote it down or printed it", "It is not stored only on this phone", "Nobody else has seen it"]) await page.getByText(label).click();
await page.getByRole("button", { name: /Continue/ }).click();
await page.getByText("You're protected.").waitFor();
await shot(page, "protected");
await page.getByRole("button", { name: /Open my wallet/ }).click();

// Home.
await page.getByText("Protected by Lifeboat").waitFor();
await page.getByText(/XLM ·/).waitFor({ timeout: 60_000 });
await page.waitForTimeout(1500);
await shot(page, "home");
const account = (await page.evaluate(() => JSON.parse(localStorage.getItem("lifeboat.wallet.v1")!).account)) as string;
ok(`wallet home loaded for ${account.slice(0, 8)}…`);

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
await shot(page, "send-waits");
await page.getByRole("button", { name: /Queue it/ }).click();
await page.getByText(/Waiting · #/).waitFor({ timeout: 120_000 });
await shot(page, "queued");
ok("$15 queued: waits 24h");
await page.getByRole("button", { name: "Done" }).click();

// Guardian veto with the Copilot.
await page.locator("nav").getByText("Guardian", { exact: true }).first().click({ timeout: 20_000 }).catch(async (e) => {
  await page.screenshot({ path: "docs/screenshots/_failure.png" });
  throw e;
});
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
await page.locator("nav").getByText("Rules", { exact: true }).first().click();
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
await page.locator("nav").getByText("Òfin", { exact: true }).first().click();
await page.getByRole("button", { name: "English", exact: true }).click();
await page.locator("nav").getByText("Home", { exact: true }).first().click();
await page.getByText("Protected by Lifeboat").waitFor();

// Cash out through a real SEP-24 anchor (SEP-45 sign-in with the browser passkey).
await page.getByRole("button", { name: /Cash out/ }).click();
await page.locator("input[inputmode=decimal]").last().fill("2");
const popupP = page.waitForEvent("popup");
await page.getByRole("button", { name: /^Cash out$/ }).last().click();
const pop = await popupP;
await pop.locator("#amount").waitFor({ timeout: 90_000 });
for (const [id, v] of Object.entries({ amount: "2", name: "Adunni", surname: "Test", email: "adunni@example.com", bank: "Test Bank", account: "0123456789" })) {
  if (await pop.locator(`#${id}`).count()) await pop.fill(`#${id}`, v);
}
await pop.getByRole("button", { name: /submit/i }).click();
await page.getByText("Paid to the anchor").waitFor({ timeout: 180_000 });
await shot(page, "cash-out");
ok("cash-out: passkey SEP-45 sign-in, anchor form, instant payment to the anchor's muxed address");
await page.getByRole("button", { name: "Done" }).click();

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

await page.locator("nav").getByText("Rules", { exact: true }).first().click();
await page.getByRole("button", { name: /Invite/ }).click();
await page.getByPlaceholder(/fingerprint/).fill(fingerprint);
await page.getByRole("button", { name: /Add \(48h\)/ }).click();
await page.getByText(/Guardian proposed/).waitFor({ timeout: 120_000 });
ok("owner proposed the new guardian on-chain (active after 48h, vetoable)");
await page.locator("nav").getByText("Home", { exact: true }).first().click();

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

await browser.close();
console.log(`\nPASS: ${n} browser checks. Screenshots in docs/screenshots/`);
