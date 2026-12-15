/**
 * Browser end-to-end test of the web app with a REAL WebAuthn passkey
 * (Chrome's virtual authenticator over CDP), against the backend and Stellar
 * testnet. Proves that browser passkey signatures verify on-chain.
 *
 *   onboarding (passkey, vault, factory deploy, decoy, faucet) ->
 *   $2 instant -> $15 queued -> guardian veto with Copilot ->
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
await page.getByText("Guardian", { exact: true }).last().click();
await page.getByText(/Guardian Copilot/).waitFor({ timeout: 60_000 });
await page.waitForTimeout(1200);
await shot(page, "guardian-copilot");
await page.getByRole("button", { name: /Yorùbá/ }).click();
await page.waitForTimeout(1500);
await shot(page, "guardian-copilot-yoruba");
await page.getByRole("button", { name: /^Veto$/ }).first().click();
await page.getByText(/Vetoed #/).waitFor({ timeout: 120_000 });
ok("guardian vetoed with ML-DSA-65 after reading the Copilot");

// Duress: lock, enter the duress PIN.
await page.getByRole("button", { name: "Lock" }).click();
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
