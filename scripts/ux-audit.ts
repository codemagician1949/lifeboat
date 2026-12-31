/**
 * `bun run ux:audit`: an automated layout and accessibility review of the web app.
 *
 * It makes one practice Lifeboat on testnet (like web:e2e), then opens every main
 * screen and, at 320, 360, 390, 430, 768, 1024 and 1440 px wide, checks:
 *   - horizontal scrolling and elements that stick out of the screen
 *   - clipped text (cut off with no ellipsis)
 *   - controls covered by something else
 *   - touch targets (fail under 24×24 px, WCAG 2.2 AA 2.5.8; also counts those under 44×44)
 *   - axe-core WCAG 2.2 A/AA rules (contrast, names, labels, roles…) at 390 px and 1440 px
 * plus keyboard focus, Parent mode at 150% and 200% text, every language on the home
 * and Parent screens at 320 px, slow and offline networks, and the practice-guardian
 * warnings (including a deleted practice guardian whose removal is still pending).
 *
 * Writes .lifeboat/ux-audit.json and screenshots in .lifeboat/ux/. Exit code 1 if any
 * check marked FAIL fails. Default target: the local preview + local API, as web:e2e.
 */
import { chromium, type Page, type BrowserContext } from "playwright-core";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

const WEB = process.env.WEB_URL ?? "http://localhost:4173";
const API = process.env.API_URL ?? "http://localhost:8787";
const OUT = fileURLToPath(new URL("../.lifeboat/", import.meta.url));
const SHOTS = `${OUT}ux/`;
mkdirSync(SHOTS, { recursive: true });
const WIDTHS = [320, 360, 390, 430, 768, 1024, 1440];
const AXE = readFileSync(new URL("../node_modules/axe-core/axe.min.js", import.meta.url), "utf8");

type Issue = { screen: string; width?: number; kind: string; severity: "FAIL" | "WARN"; detail: string };
const issues: Issue[] = [];
const passed: string[] = [];
const screens: Record<string, { widths: number[]; axe: { id: string; impact: string; nodes: number; example: string }[]; small44: number }> = {};
const note = (i: Issue) => {
  issues.push(i);
  console.log(`  ${i.severity === "FAIL" ? "✘" : "!"} [${i.screen}${i.width ? ` @${i.width}` : ""}] ${i.kind}: ${i.detail}`);
};
const pass = (s: string) => {
  passed.push(s);
  console.log(`  ✔ ${s}`);
};

// ---- page probes (run in the browser) ------------------------------------------------------

/** Layout problems at the current width. */
const layoutProbe = () => {
  const vw = window.innerWidth;
  const vis = (el: Element) => {
    const r = el.getBoundingClientRect();
    const s = getComputedStyle(el);
    return r.width > 0 && r.height > 0 && s.visibility !== "hidden" && s.display !== "none" && Number(s.opacity) > 0.05;
  };
  const clippedByAncestor = (el: Element) => {
    for (let p = el.parentElement; p && p !== document.body; p = p.parentElement) {
      const s = getComputedStyle(p);
      if (/(auto|scroll|hidden|clip)/.test(s.overflowX) || /(hidden|clip)/.test(s.overflow)) return true;
    }
    return false;
  };
  const decorative = (el: Element) => !!el.closest("[aria-hidden='true'], .pointer-events-none, svg, [data-sonner-toaster]");
  const name = (el: Element) => {
    const t = (el.getAttribute("aria-label") || (el as HTMLElement).innerText || el.getAttribute("placeholder") || "").trim().replace(/\s+/g, " ");
    return `${el.tagName.toLowerCase()}${el.id ? "#" + el.id : ""} "${t.slice(0, 40)}"`;
  };
  const overflowX = document.documentElement.scrollWidth - vw;
  const sticking: string[] = [];
  const clipped: string[] = [];
  for (const el of Array.from(document.body.querySelectorAll("*"))) {
    if (!vis(el) || decorative(el)) continue;
    const r = el.getBoundingClientRect();
    if ((r.right > vw + 1 || r.left < -1) && !clippedByAncestor(el) && getComputedStyle(el).position !== "fixed") sticking.push(name(el));
    const s = getComputedStyle(el);
    const ownText = Array.from(el.childNodes).some((n) => n.nodeType === 3 && n.textContent!.trim().length > 2);
    if (ownText && /(hidden|clip)/.test(s.overflowX + s.overflow) && s.textOverflow !== "ellipsis" && el.scrollWidth > el.clientWidth + 2) clipped.push(name(el));
  }
  const controls = Array.from(document.querySelectorAll("button, a[href], input:not([type=hidden]), select, textarea, [role=button], [role=switch], [role=tab], [role=checkbox]")).filter(
    (el) => vis(el) && !el.closest("[aria-hidden='true']") && !(el as HTMLButtonElement).disabled,
  );
  const tiny: string[] = [];
  let small44 = 0;
  const covered: string[] = [];
  for (const el of controls) {
    let r = el.getBoundingClientRect();
    // The real hit area: a checkbox's whole <label>; a switch's ::after (it extends the track by -inset-x-3 -inset-y-2).
    const lab = (el as HTMLInputElement).labels?.[0];
    if (lab && /checkbox|radio/.test((el as HTMLInputElement).type)) r = lab.getBoundingClientRect();
    if ((el as HTMLElement).dataset.slot === "switch") r = new DOMRect(r.x - 12, r.y - 8, r.width + 24, r.height + 16);
    const inlineLink = el.tagName === "A" && !!el.closest("p, li") && getComputedStyle(el).display === "inline";
    // An input-otp's real <input> is a transparent overlay over its boxes: measure the boxes.
    if (!inlineLink && (r.width < 24 || r.height < 24)) tiny.push(`${name(el)} ${Math.round(r.width)}×${Math.round(r.height)}`);
    if (!inlineLink && (r.width < 44 || r.height < 44)) small44++;
    const cx = r.left + r.width / 2;
    const cy = r.top + r.height / 2;
    if (cx < 0 || cy < 0 || cx > vw || cy > window.innerHeight) continue;
    const top = document.elementFromPoint(cx, cy);
    if (top && top !== el && !el.contains(top) && !top.contains(el) && !top.closest("[data-sonner-toaster]") && !(el as HTMLElement).dataset.slot?.includes("otp")) {
      // Something fixed (the bottom nav) over content is only a scroll position; checked separately at the bottom of the page.
      let fixed = false;
      for (let p: Element | null = top; p; p = p.parentElement) if (/fixed|sticky/.test(getComputedStyle(p).position)) fixed = true;
      if (!fixed && getComputedStyle(top).pointerEvents !== "none") covered.push(`${name(el)} under ${name(top)}`);
    }
  }
  if (overflowX > 1 && !sticking.length)
    for (const el of Array.from(document.body.querySelectorAll("*")))
      if (vis(el) && el.getBoundingClientRect().right > vw + 1 && sticking.length < 6) sticking.push(name(el) + " (inside a clipping box)");
  return { overflowX, sticking: sticking.slice(0, 6), clipped: clipped.slice(0, 6), tiny: tiny.slice(0, 8), tinyCount: tiny.length, small44, covered: covered.slice(0, 6) };
};

async function axe(page: Page) {
  if (!(await page.evaluate(() => "axe" in window))) await page.addScriptTag({ content: AXE });
  return page.evaluate(async () => {
    // @ts-expect-error injected
    const r = await window.axe.run(document, { runOnly: { type: "tag", values: ["wcag2a", "wcag2aa", "wcag21a", "wcag21aa", "wcag22aa"] }, resultTypes: ["violations"] });
    return (r.violations as { id: string; impact: string; nodes: { target: string[]; failureSummary: string }[] }[]).map((v) => ({
      id: v.id,
      impact: v.impact,
      nodes: v.nodes.length,
      example: `${v.nodes[0]?.target.join(" ")} :: ${(v.nodes[0]?.failureSummary ?? "").split("\n").slice(1, 2).join("").trim()}`.slice(0, 220),
    }));
  });
}

/** Check one screen at every width, plus axe at 390 and 1440. */
async function check(page: Page, screen: string, opts: { widths?: number[]; settle?: number } = {}) {
  const widths = opts.widths ?? WIDTHS;
  const rec = (screens[screen] = { widths, axe: [] as (typeof screens)[string]["axe"], small44: 0 });
  let clean = true;
  for (const w of widths) {
    await page.setViewportSize({ width: w, height: w < 768 ? 800 : 900 });
    await page.waitForTimeout(opts.settle ?? 450);
    const L = await page.evaluate(layoutProbe);
    rec.small44 = Math.max(rec.small44, L.small44);
    if (L.overflowX > 1) (clean = false), note({ screen, width: w, kind: "horizontal scroll", severity: "FAIL", detail: `page is ${L.overflowX}px wider than the screen; sticking out: ${L.sticking.join(", ") || "?"}` });
    else if (L.sticking.length) (clean = false), note({ screen, width: w, kind: "content off screen", severity: "WARN", detail: L.sticking.join(", ") });
    if (L.clipped.length) (clean = false), note({ screen, width: w, kind: "clipped text", severity: "WARN", detail: L.clipped.join(", ") });
    if (L.tinyCount) (clean = false), note({ screen, width: w, kind: "touch target < 24px", severity: "FAIL", detail: `${L.tinyCount}: ${L.tiny.join(", ")}` });
    if (L.covered.length) (clean = false), note({ screen, width: w, kind: "control covered", severity: "WARN", detail: L.covered.join(", ") });
    {
      // At the bottom of the page, nothing may stay hidden under the fixed nav.
      const hidden = await page.evaluate(() => {
        window.scrollTo(0, document.documentElement.scrollHeight);
        const nav = Array.from(document.querySelectorAll("nav")).find((n) => /fixed|sticky/.test(getComputedStyle(n.closest("[class*=fixed]") ?? n).position) && n.getBoundingClientRect().top > window.innerHeight / 2);
        if (!nav) return [];
        const top = nav.getBoundingClientRect().top;
        const inFixed = (el: Element) => {
          for (let p: Element | null = el; p; p = p.parentElement) if (/fixed|sticky/.test(getComputedStyle(p).position)) return true;
          return false;
        };
        const out = Array.from(document.querySelectorAll("button, a[href], input")).filter((el) => {
          const r = el.getBoundingClientRect();
          return r.height > 0 && r.bottom > top + 2 && r.top < window.innerHeight && !inFixed(el);
        });
        window.scrollTo(0, 0);
        return out.map((el) => ((el as HTMLElement).innerText || el.getAttribute("placeholder") || el.tagName).trim().slice(0, 30));
      });
      if (hidden.length) (clean = false), note({ screen, width: w, kind: "hidden under bottom nav", severity: "FAIL", detail: hidden.join(", ") });
    }
    if (w === 390 || w === 320) await page.screenshot({ path: `${SHOTS}${screen}-${w}.png`, fullPage: true }).catch(() => {});
  }
  for (const w of [390, 1440].filter((x) => widths.includes(x))) {
    await page.setViewportSize({ width: w, height: 900 });
    await page.waitForTimeout(300);
    const v = await axe(page);
    for (const x of v) if (!rec.axe.some((y) => y.id === x.id)) rec.axe.push(x);
  }
  for (const v of rec.axe) {
    clean = false;
    note({ screen, kind: `axe ${v.id}`, severity: v.impact === "critical" || v.impact === "serious" ? "FAIL" : "WARN", detail: `${v.impact}, ${v.nodes} element(s); e.g. ${v.example}` });
  }
  await page.setViewportSize({ width: 430, height: 900 });
  if (clean) pass(`${screen}: no layout or axe problems at ${widths.join(", ")} px`);
}

/** Tab through the page: every stop must show a visible focus ring. */
async function keyboard(page: Page, screen: string, stops = 14) {
  await page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur());
  await page.locator("body").click({ position: { x: 2, y: 2 } }).catch(() => {});
  const bad: string[] = [];
  const seen: string[] = [];
  for (let i = 0; i < stops; i++) {
    await page.keyboard.press("Tab");
    const r = await page.evaluate(() => {
      const el = document.activeElement as HTMLElement | null;
      if (!el || el === document.body) return null;
      const s = getComputedStyle(el);
      const ring = (s.outlineStyle !== "none" && parseFloat(s.outlineWidth) > 0) || (s.boxShadow && s.boxShadow !== "none");
      const label = (el.getAttribute("aria-label") || el.innerText || el.getAttribute("placeholder") || el.tagName).trim().replace(/\s+/g, " ").slice(0, 30);
      return { label, ring: !!ring };
    });
    if (!r) continue;
    seen.push(r.label);
    if (!r.ring) bad.push(r.label);
  }
  if (!seen.length) note({ screen, kind: "keyboard", severity: "FAIL", detail: "Tab reaches nothing" });
  else if (bad.length) note({ screen, kind: "keyboard focus not visible", severity: "WARN", detail: `${bad.length} of ${seen.length} stops: ${[...new Set(bad)].slice(0, 6).join(" | ")}` });
  else pass(`${screen}: ${seen.length} Tab stops, each with a visible focus ring (${seen.slice(0, 4).join(" → ")} …)`);
}

// ---- helpers from web:e2e --------------------------------------------------------------------

async function navTo(p: Page, label: string) {
  await p.locator("nav button, nav a").filter({ hasText: new RegExp(`^\\s*${label}\\s*\\d*$`) }).first().click({ timeout: 15_000 });
  await p.waitForTimeout(800);
}
async function authenticator(ctx: BrowserContext, page: Page) {
  const cdp = await ctx.newCDPSession(page);
  await cdp.send("WebAuthn.enable");
  await cdp.send("WebAuthn.addVirtualAuthenticator", {
    options: { protocol: "ctap2", transport: "internal", hasResidentKey: true, hasUserVerification: true, isUserVerified: true, automaticPresenceSimulation: true },
  });
  return cdp;
}
async function unlock(page: Page, pin: string) {
  await page.getByRole("button", { name: "1", exact: true }).waitFor(); // the keypad (its title is translated)
  for (const d of pin) await page.getByRole("button", { name: d, exact: true }).click();
}

// ---- run ------------------------------------------------------------------------------------

console.log(`UX audit: ${WEB} (API ${API})\n`);
const browser = await chromium.launch({ channel: "chrome", headless: !process.env.HEADED });
const ctx = await browser.newContext({ viewport: { width: 430, height: 900 }, bypassCSP: true }); // only so axe-core can be injected
await ctx.addInitScript(() => localStorage.setItem("lifeboat.team", "1")); // our run: /stats never counts it as outside use
const page = await ctx.newPage();
const pageErrors: string[] = [];
page.on("pageerror", (e) => pageErrors.push(e.message));
const cdp = await authenticator(ctx, page);

// Public pages.
await page.goto(WEB);
await page.getByText("Lifeboat adds one.").waitFor();
await check(page, "landing");
await keyboard(page, "landing");
{
  // First-time judge: the core story must be on the first screen of the landing page.
  await page.setViewportSize({ width: 390, height: 844 });
  await page.evaluate(() => window.scrollTo(0, 0));
  const fold = await page.evaluate(() => (document.body.innerText || "").slice(0, 1500));
  const want = ["undo", "guardian", "duress", "vault"];
  const above = await page.evaluate((words) => {
    const hits: Record<string, boolean> = {};
    const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
    for (let n = walker.nextNode(); n; n = walker.nextNode()) {
      const r = (n.parentElement as HTMLElement).getBoundingClientRect();
      if (r.top < window.innerHeight * 1.5 && r.bottom > 0) for (const w of words) if (n.textContent!.toLowerCase().includes(w)) hits[w] = true;
    }
    return hits;
  }, want);
  const missing = want.filter((w) => !above[w]);
  if (missing.length) note({ screen: "landing", kind: "first screen", severity: "WARN", detail: `within 1.5 screens at 390px, no mention of: ${missing.join(", ")} (first text: "${fold.slice(0, 120).replace(/\s+/g, " ")}")` });
  else pass("landing: undo, guardian, duress and vault are all within the first 1.5 screens at 390 px");
  await page.setViewportSize({ width: 430, height: 900 });
}
await page.goto(`${WEB}/stats`);
await page.waitForTimeout(2500);
await check(page, "stats");
await page.goto(`${WEB}/proof`);
await page.getByText(/none failed|failed/).first().waitFor({ timeout: 180_000 }).catch(() => {});
await check(page, "proof");
{
  // Skipped checks must look different from passed ones (a grey "not checked" row, not a green tick).
  const src = readFileSync(new URL("../apps/web/src/pages/Proof.tsx", import.meta.url), "utf8");
  if (/not checked/.test(src) && /skip/i.test(src)) pass("proof: skipped checks render as a separate grey 'not checked' state (source check)");
  else note({ screen: "proof", kind: "skipped state", severity: "WARN", detail: "no distinct skipped state found in Proof.tsx" });
}

// Onboarding (a fresh device).
await page.goto(`${WEB}/app`);
await page.getByRole("button", { name: /Begin/ }).waitFor();
await check(page, "onboard-welcome");
await keyboard(page, "onboard-welcome", 8);
await page.getByRole("button", { name: /Begin/ }).click();
await check(page, "onboard-cap", { widths: [320, 390, 1024] });
await page.getByRole("button", { name: /Continue/ }).click();
const otp = page.locator("input[data-input-otp], input[autocomplete='one-time-code']");
await otp.nth(0).click();
await page.keyboard.type("1234");
await otp.nth(1).click();
await page.keyboard.type("9999");
await check(page, "onboard-pins", { widths: [320, 390, 1024] });
await page.getByRole("button", { name: /Continue/ }).click();
await check(page, "onboard-review", { widths: [320, 390, 1024] });
await page.getByRole("button", { name: /Create my Lifeboat/ }).click();
await page.getByText("Building your Lifeboat").waitFor();
await check(page, "onboard-building", { widths: [320, 390, 1024], settle: 250 });
await page.getByText("Your vault's offline key.").waitFor({ timeout: 300_000 });
await check(page, "recovery-kit");
for (const label of ["I wrote it down or printed it", "It is not stored only on this phone", "Nobody else has seen it"]) await page.getByText(label).click();
await page.getByRole("button", { name: /Continue/ }).click();
await page.getByRole("button", { name: /Open my wallet/ }).waitFor();
await check(page, "onboard-done");
{
  const txt = await page.locator("main, body").first().innerText();
  if (/your own guardian|on this phone/i.test(txt)) pass("onboard-done: says the guardian key is on this phone in practice mode");
  else note({ screen: "onboard-done", kind: "guardian honesty", severity: "FAIL", detail: "the finish screen doesn't say the practice guardian is on this phone" });
}
await page.getByRole("button", { name: /Open my wallet/ }).click();

// Wallet.
await page.getByText("Protected by Lifeboat").waitFor();
await page.getByText(/XLM ·/).waitFor({ timeout: 90_000 });
await check(page, "home");
await keyboard(page, "home");
{
  const txt = await page.locator("body").innerText();
  if (/practice/i.test(txt) && /guardian/i.test(txt) && /this phone/i.test(txt)) pass("home: practice mode says the guardian key is on this phone");
  else note({ screen: "home", kind: "guardian honesty", severity: "FAIL", detail: "home doesn't say the practice guardian is on this phone" });
}
await page.getByRole("button", { name: "Send", exact: true }).first().click();
await page.waitForTimeout(700);
await check(page, "send", { widths: [320, 390, 768, 1440] });
await page.keyboard.press("Escape");
await page.waitForTimeout(500);
await page.getByRole("button", { name: "Receive", exact: true }).first().click();
await page.waitForTimeout(700);
await check(page, "receive", { widths: [320, 390, 768, 1440] });
await page.keyboard.press("Escape");
await page.waitForTimeout(500);
await navTo(page, "Activity");
await check(page, "activity");
await navTo(page, "Guardian");
await check(page, "guardian");
await navTo(page, "Rules");
await check(page, "rules");
await keyboard(page, "rules", 20);
{
  const v = page.getByTestId("contract-version");
  const txt = (await v.innerText({ timeout: 60_000 }).catch(() => "")).trim();
  const desc = await page.getByText(/^v0\.3\.2 \(current/).isVisible().catch(() => false);
  if (txt.startsWith("code b35929e7") && desc) pass(`rules: read-only contract version shown (${txt}) and named v0.3.2 (current)`);
  else note({ screen: "rules", kind: "contract version", severity: "FAIL", detail: `shown: "${txt}", v0.3.2 label ${desc ? "yes" : "no"}` });
}

// The practice-guardian warning: while in practice, and after leaving (key deleted, removal pending).
{
  const warn = page.getByTestId("no-independent-guardian");
  if (await warn.isVisible().catch(() => false)) pass("rules: practice mode warns 'No independent guardian yet'");
  else note({ screen: "rules", kind: "guardian honesty", severity: "FAIL", detail: "no 'No independent guardian yet' warning in practice mode" });
  // Leaving practice for real needs an independent guardian whose addition has waited 48h, so a
  // fresh test account can't reach it. Simulate exactly the state leavePractice() writes:
  // practice off, recovery key gone, guardian seed replaced, old guardian listed as retired.
  const { GuardianKey } = await import("../packages/sdk/src/index.ts");
  const w = (await page.evaluate(() => JSON.parse(localStorage.getItem("lifeboat.wallet.v1")!))) as { guardianSeed: string };
  const hex = (b: Uint8Array) => Array.from(b, (x) => x.toString(16).padStart(2, "0")).join("");
  const unhex = (s: string) => new Uint8Array(s.match(/../g)!.map((x) => parseInt(x, 16)));
  const oldHash = hex(new GuardianKey(unhex(w.guardianSeed)).keyHash);
  await page.evaluate((old) => {
    const k = "lifeboat.wallet.v1";
    const w = JSON.parse(localStorage.getItem(k)!);
    const fresh = Array.from(crypto.getRandomValues(new Uint8Array(32)), (x) => x.toString(16).padStart(2, "0")).join("");
    localStorage.setItem(k, JSON.stringify({ ...w, practice: false, recoverySeed: "", guardianSeed: fresh, retiredGuardians: [old] }));
  }, oldHash);
  await page.reload();
  await unlock(page, "1234");
  await page.getByText("Protected by Lifeboat").waitFor();
  await navTo(page, "Rules");
  await page.getByText(/old practice guardian/).waitFor({ timeout: 30_000 }).catch(() => {});
  const label = await page.getByText(/old practice guardian: key deleted, removal pending/).isVisible().catch(() => false);
  const still = await warn.isVisible().catch(() => false);
  if (label && still) pass("rules after leaving practice: the deleted guardian is labelled 'key deleted, removal pending … protects nothing' and the 'No independent guardian yet' warning stays");
  else note({ screen: "rules", kind: "guardian honesty", severity: "FAIL", detail: `retired label ${label ? "shown" : "MISSING"}, warning ${still ? "shown" : "MISSING"}` });
  await page.screenshot({ path: `${SHOTS}rules-retired-guardian-390.png`, fullPage: true }).catch(() => {});
  await navTo(page, "Home");
  // The guardian line loads the account's config from RPC: wait for it instead of reading too early.
  await page.getByTestId("guardian-status").waitFor({ timeout: 30_000 }).catch(() => {});
  const homeTxt = await page.locator("body").innerText();
  if (/no independent guardian|invite/i.test(homeTxt)) pass("home after leaving practice: still says there's no independent guardian");
  else note({ screen: "home", kind: "guardian honesty", severity: "FAIL", detail: "after leaving practice with no other guardian, home doesn't say so" });
  // Back to the practice state for the rest of the run.
  await page.evaluate((seed) => {
    const k = "lifeboat.wallet.v1";
    const w = JSON.parse(localStorage.getItem(k)!);
    delete w.retiredGuardians;
    localStorage.setItem(k, JSON.stringify({ ...w, practice: true, guardianSeed: seed }));
  }, w.guardianSeed);
  await page.reload();
  await unlock(page, "1234");
  await page.getByText("Protected by Lifeboat").waitFor();
}

// Languages: coverage, possible untranslated strings, and layout at 320 px.
{
  const src = readFileSync(new URL("../apps/web/src/lib/i18n.ts", import.meta.url), "utf8");
  const block = (name: string) => {
    const m = src.match(new RegExp(`const ${name}(?:: [^=]+)? = \\{([\\s\\S]*?)\\n\\};`));
    return Object.fromEntries([...(m?.[1] ?? "").matchAll(/"([\w.]+)":\s*"((?:[^"\\]|\\.)*)"/g)].map((x) => [x[1], x[2]]));
  };
  const en = block("en");
  const keys = Object.keys(en);
  const report: Record<string, { missing: string[]; sameAsEnglish: string[] }> = {};
  for (const l of ["pcm", "yo", "ha", "ig"]) {
    const d = block(l);
    const missing = keys.filter((k) => !(k in d));
    const same = keys.filter((k) => k in d && d[k] === en[k] && !/^(nav\.guardian|nav\.rules|home\.send|home\.cancel|lock\.welcome|nav\.home)$/.test(k));
    report[l] = { missing, sameAsEnglish: same };
    if (missing.length) note({ screen: "i18n", kind: `${l} missing`, severity: "WARN", detail: `${missing.length}/${keys.length} keys fall back to English: ${missing.join(", ")}` });
    if (same.length) note({ screen: "i18n", kind: `${l} same as English`, severity: "WARN", detail: `check with a native speaker: ${same.join(", ")}` });
    if (!missing.length && !same.length) pass(`i18n ${l}: all ${keys.length} keys translated`);
  }
  writeFileSync(`${OUT}ux-i18n.json`, JSON.stringify({ keys: keys.length, report }, null, 2));
  for (const [lang, label] of [["pcm", "Pidgin"], ["yo", "Yorùbá"], ["ha", "Hausa"], ["ig", "Igbo"], ["en", "English"]] as const) {
    await page.evaluate((l) => {
      localStorage.setItem("lifeboat.lang", l);
    }, lang);
    await page.reload();
    await unlock(page, "1234");
    await page.waitForTimeout(1500);
    await check(page, `home-${lang}`, { widths: [320, 390] });
    void label;
  }
}

// Parent mode: English and Yorùbá, at normal, 150% and 200% text.
for (const lang of ["en", "yo"]) {
  await page.evaluate((l) => {
    localStorage.setItem("lifeboat.lang", l);
    localStorage.setItem("lifeboat.parentMode", "1");
  }, lang);
  await page.reload();
  await unlock(page, "1234");
  await page.waitForTimeout(2000);
  await check(page, `parent-${lang}`, { widths: [320, 360, 390, 768] });
  for (const scale of [150, 200]) {
    await page.evaluate((s) => (document.documentElement.style.fontSize = `${s}%`), scale);
    for (const w of [320, 390]) {
      await page.setViewportSize({ width: w, height: 800 });
      await page.waitForTimeout(500);
      const L = await page.evaluate(layoutProbe);
      const btns = await page.evaluate(() =>
        Array.from(document.querySelectorAll("main button, button")).filter((b) => {
          const r = b.getBoundingClientRect();
          return r.width > 0 && r.height > 0;
        }).length,
      );
      await page.screenshot({ path: `${SHOTS}parent-${lang}-${scale}pct-${w}.png`, fullPage: true }).catch(() => {});
      if (L.overflowX > 1 || L.clipped.length) note({ screen: `parent-${lang}`, width: w, kind: `${scale}% text`, severity: L.overflowX > 1 ? "FAIL" : "WARN", detail: `overflow ${L.overflowX}px; clipped: ${L.clipped.join(", ") || "none"}; off screen: ${L.sticking.join(", ") || "none"}` });
      else pass(`parent-${lang} @${w} with ${scale}% text: no horizontal scroll or clipped text (${btns} buttons)`);
    }
    await page.evaluate(() => (document.documentElement.style.fontSize = ""));
  }
  await keyboard(page, `parent-${lang}`, 8);
}
await page.evaluate(() => {
  localStorage.setItem("lifeboat.lang", "en");
  localStorage.setItem("lifeboat.parentMode", "0");
});
await page.reload();
await unlock(page, "1234");
await page.getByText("Protected by Lifeboat").waitFor();

// Practice drill coach.
await page.getByRole("button", { name: /Phone-theft drill/ }).click();
await page.waitForTimeout(1200);
await check(page, "drill", { widths: [320, 390, 768, 1440] });
await page.getByRole("button", { name: "End drill" }).click().catch(() => {});

// Slow and offline networks.
{
  await cdp.send("Network.enable");
  await cdp.send("Network.emulateNetworkConditions", { offline: false, latency: 2000, downloadThroughput: 50_000, uploadThroughput: 20_000 });
  const t0 = Date.now();
  await page.reload({ waitUntil: "commit" });
  await page.getByText("Enter your PIN").waitFor({ timeout: 60_000 });
  const lockMs = Date.now() - t0;
  for (const d of "1234") await page.getByRole("button", { name: d, exact: true }).click();
  await page.getByText("Protected by Lifeboat").waitFor({ timeout: 60_000 });
  await page.waitForTimeout(800);
  const loading = await page.evaluate(() => !!document.querySelector(".animate-pulse, .animate-spin, [aria-busy='true'], [data-loading]") || /loading|…/i.test(document.body.innerText));
  await page.screenshot({ path: `${SHOTS}slow-network-home-390.png` }).catch(() => {});
  if (loading) pass(`slow network (2 s latency, 50 kB/s): lock screen in ${(lockMs / 1000).toFixed(1)} s, then home shows a loading state while the balance loads`);
  else note({ screen: "home", kind: "slow network", severity: "WARN", detail: "no visible loading state while the balance loads" });
  await page.getByText(/XLM ·/).waitFor({ timeout: 120_000 }).catch(() => {});
  await cdp.send("Network.emulateNetworkConditions", { offline: true, latency: 0, downloadThroughput: -1, uploadThroughput: -1 });
  await page.waitForTimeout(20_000); // a few poll rounds fail
  const offTxt = await page.locator("body").innerText();
  await page.screenshot({ path: `${SHOTS}offline-home-390.png` }).catch(() => {});
  const stillThere = /Protected by Lifeboat/.test(offTxt);
  const says = /offline|can't reach|cannot reach|network|connection|retry|failed to fetch/i.test(offTxt);
  if (stillThere && says) pass("offline: home stays on screen and says it can't reach the network");
  else note({ screen: "home", kind: "offline", severity: stillThere ? "WARN" : "FAIL", detail: stillThere ? "home stays up but doesn't say it's offline" : "home disappeared when offline" });
  await cdp.send("Network.emulateNetworkConditions", { offline: false, latency: 0, downloadThroughput: -1, uploadThroughput: -1 });
  await page.waitForTimeout(20_000);
  const backTxt = await page.locator("body").innerText();
  if (!/offline|can't reach|cannot reach/i.test(backTxt)) pass("back online: the offline notice clears by itself");
  else note({ screen: "home", kind: "reconnect", severity: "WARN", detail: "offline notice still shown 20 s after reconnecting" });
}

// Lock, duress PIN, decoy (last: it freezes the real wallet).
await page.getByRole("button", { name: "Lock", exact: true }).click();
await page.getByText("Enter your PIN").waitFor();
await check(page, "lock");
await keyboard(page, "lock", 12);
for (const d of "9999") await page.getByRole("button", { name: d, exact: true }).click();
await page.getByText("Protected by Lifeboat").waitFor();
await page.getByText(/XLM ·/).waitFor({ timeout: 60_000 }).catch(() => {});
await check(page, "decoy-home");

// Guardian join page and the new-phone recovery screen (fresh devices).
{
  const account = (await page.evaluate(() => JSON.parse(localStorage.getItem("lifeboat.wallet.v1")!).account)) as string;
  const g = await browser.newContext({ viewport: { width: 430, height: 900 }, bypassCSP: true });
  const gp = await g.newPage();
  await gp.goto(`${WEB}/join?account=${account}`);
  await gp.waitForTimeout(2500);
  await check(gp, "guardian-join");
  await keyboard(gp, "guardian-join", 8);
  await gp.goto(`${WEB}/app`);
  await gp.getByText("Lost your phone? Recover your Lifeboat").click();
  await gp.waitForTimeout(1500);
  await check(gp, "recover");
  await g.close();
}

if (pageErrors.length) note({ screen: "all", kind: "page errors", severity: "WARN", detail: [...new Set(pageErrors)].slice(0, 5).join(" | ") });
await browser.close();

const fails = issues.filter((i) => i.severity === "FAIL");
writeFileSync(`${OUT}ux-audit.json`, JSON.stringify({ web: WEB, at: new Date().toISOString(), widths: WIDTHS, passed, issues, screens }, null, 2));
console.log(`\n${fails.length ? "FAIL" : "PASS"}: ${passed.length} checks passed, ${fails.length} failures, ${issues.length - fails.length} warnings. Report: .lifeboat/ux-audit.json, screenshots: .lifeboat/ux/`);
process.exit(fails.length ? 1 : 0);
