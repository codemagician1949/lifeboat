// Two onboardings at the same moment against the live site (team-labelled, so /stats counts them as ours).
import { chromium } from "playwright-core";
const WEB = process.env.WEB_URL ?? "https://lifeboat-theta.vercel.app";
const browser = await chromium.launch({ channel: "chrome" });
async function signup(n: number) {
  const ctx = await browser.newContext({ viewport: { width: 430, height: 900 } });
  await ctx.addInitScript(() => localStorage.setItem("lifeboat.team", "1"));
  const page = await ctx.newPage();
  const cdp = await ctx.newCDPSession(page);
  await cdp.send("WebAuthn.enable");
  await cdp.send("WebAuthn.addVirtualAuthenticator", { options: { protocol: "ctap2", transport: "internal", hasResidentKey: true, hasUserVerification: true, isUserVerified: true, automaticPresenceSimulation: true } });
  await page.goto(`${WEB}/app`);
  await page.getByRole("button", { name: /Begin/ }).click();
  await page.getByRole("button", { name: /Continue/ }).click();
  const otp = page.locator("input[data-input-otp], input[autocomplete='one-time-code']");
  await otp.nth(0).click(); await page.keyboard.type("1234");
  await otp.nth(1).click(); await page.keyboard.type("9999");
  await page.getByRole("button", { name: /Continue/ }).click();
  return { page, go: () => page.getByRole("button", { name: /Create my Lifeboat/ }).click() };
}
const a = await signup(1), b = await signup(2);
const t0 = Date.now();
await Promise.all([a.go(), b.go()]); // both press "Create" together
const wait = async (name: string, page: typeof a.page) => {
  const kit = page.getByText("Your vault's offline key.");
  const err = page.getByTestId("onboard-error");
  const r = await Promise.race([kit.waitFor({ timeout: 240_000 }).then(() => "kit"), err.waitFor({ timeout: 240_000 }).then(async () => "error: " + (await err.innerText()).trim())]);
  return `${name}: ${r === "kit" ? "reached the Recovery Kit" : r} after ${Math.round((Date.now() - t0) / 1000)} s`;
};
const res = await Promise.all([wait("signup A", a.page), wait("signup B", b.page)]);
console.log(res.join("\n"));
await browser.close();
process.exit(res.every((r) => r.includes("Recovery Kit")) ? 0 : 1);
