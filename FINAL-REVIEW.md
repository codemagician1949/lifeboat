# Final review (Dec 30, 2026)

This is the last pre-submission review of Lifeboat. It covers an outside audit of the v0.3.2 build and an automated UX and accessibility review. Each finding shows the verdict, what changed, the evidence, and what's still open. Everything runs on Stellar **testnet**.

The last section lists what only a person can check.

## How to rerun every check

| Command | Result (Dec 30) |
|---|---|
| `SKIP_TESTNET=1 bun run verify` | `PASS: all 7 steps` (fmt, Wasm build, clippy, 160 Rust tests, 117 TS tests, tsc, web build) |
| `bun run ux:audit` (new) | `PASS: 55 checks passed, 0 failures, 5 warnings` (the warnings are translation items, below). Needs `bun run api` and `vite preview`, like `web:e2e` |
| `bun run web:e2e` | 27/27 browser checks, local build + local API, and again against the live site after deploy |
| `bun run proof` | `PASS: 24/24 claims checked`; https://lifeboat-theta.vercel.app/proof checks 25 in the browser |
| `bun run fees` (new) | `TOTAL: 19 transactions, 1.8873729 XLM (≈ $0.2066)`, recomputed from Horizon for the Dec 29 demo |

`ux:audit` writes `.lifeboat/ux-audit.json`, `.lifeboat/ux-i18n.json` and screenshots in `.lifeboat/ux/`. They're local output and stay out of git.

## Part 1: the outside audit

| # | Finding | Verdict | Severity | Change | Evidence |
|---|---|---|---|---|---|
| 1 | Re-verify LB-01 to LB-07 everywhere | Confirmed done; one more gap found (row 4) | High | The fixes shipped in v0.3.2 on Dec 29 (contracts, SDK, app, backend, testnet) | 160 Rust tests (the new ones are named in threat-model rows 57–63), `demo:e2e` 29/29, `services:e2e` 22/22, threat-model rows 57–63 |
| 2 | Duress freeze promised "at the same moment" | Confirmed (wording only; the retry logic was already in) | Medium | Every mention now says: sent in the same tap, confirmed on-chain within seconds when online, retried until confirmed when offline; until then only the instant cap can move. The app now also says when it's offline | `ux:audit`: offline notice appears and clears on reconnect; `apps/web/test/duress.test.ts` (requested → submitted → confirmed, retries) |
| 3 | Older accounts keep older rules | Confirmed | Medium | The README lists the versions in circulation, what older accounts lack, and how to check. **New:** Settings → "Contract version" (read-only) hashes the account's on-chain Wasm and names it v0.3.2, or says what an older one lacks. No upgrade button (deliberate) | `ux:audit`: "read-only contract version shown (code b35929e7…) and named v0.3.2 (current)" |
| 4 | Practice mode could mislead | Confirmed, plus a gap the audit missed | High | (a) After leaving practice mode, the deleted practice guardian appeared as "guardian 1". It's now labelled "key deleted, removal pending (7 days), protects nothing". (b) A red "No independent guardian yet" warning shows when every guardian key is on this phone or deleted. (c) Home and Parent mode say the guardian key is on this phone. (d) The finish screen now says "Your Lifeboat is live" and that you're your own guardian until you invite someone; it used to say "You're protected." The decoy never shows these lines, so it still looks normal | `ux:audit`: 4 guardian-honesty checks, including the post-practice state |
| 5 | README hash labels didn't match their links | Confirmed (labels left over from the previous run; the links were right) | Medium | 4 labels fixed; every tx link in the docs rechecked | label = link prefix for every link in README and docs |
| 6 | Fee claim (2.98 XLM / 15 txs) | Confirmed | Medium | Fixed to 1.887 XLM / 19 txs (Dec 29) in the README, BUIDL draft and demo script, with per-action costs. New `bun run fees` recomputes it from Horizon | `bun run fees` |
| 7 | Proof wording claimed more than it checked | Partly confirmed | Low | "Rescue sent everything" → "every asset the rescue moved went to the vault"; "runs the release" → "runs the exact Wasm published in the release (SHA-256 match)"; the duress and freeze claims name only what's on-chain. Skipped checks stay a grey "not checked" row | `bun run proof` 24/24 |
| 8 | "Undo" needed qualifying | Confirmed | Low | README top and landing page: a payment that already went through is final; only a waiting one can be stopped | — |
| 9 | Post-quantum claim overstated | Confirmed: "the keys that can change the rules are post-quantum" was wrong | Medium | Now names the ML-DSA-65 keys (guardian and vault recovery: veto, rescue, co-sign upgrades) and the conventional ones (owner passkey P-256 proposes rule changes; freeze-only key Ed25519; Stellar transactions Ed25519). Landing, move-in screen, README and BUIDL | — |
| 10 | Core story hard to find | Partly confirmed | Low | The landing hero now lists the six core steps (wait → veto → duress decoy → confirmed freeze → vault-only rescue → check on /proof) in place of three generic feature chips | `ux:audit`: undo, guardian, duress and vault all within 1.5 screens at 390 px |
| 11 | UX / accessibility | Confirmed: real issues found and fixed (Part 2) | Medium | See Part 2 | `ux:audit` 55/0/5 |
| 12 | Counts across docs | Confirmed and fixed (Dec 29–30) | Low | 160 Rust, 117 TS, 27 browser, 25 browser-proof, 24 CLI-proof, 7 offline steps everywhere | grep of README, AGENTS, BUIDL, STATUS, DEMO-SCRIPT |
| 13 | Traction | Confirmed and already honest | — | No change. /stats on Dec 30: 213 Lifeboats, all ours, 0 outside | `GET /stats` |

## Part 2: automated UX and accessibility review (`bun run ux:audit`)

**What it does:**
- Makes a real practice Lifeboat on testnet with a virtual passkey.
- Opens 24 screens:
  - landing, stats, proof;
  - the six onboarding steps;
  - home, send, receive, activity, guardian, rules;
  - home in all 5 languages;
  - Parent mode in English and Yorùbá;
  - drill, lock, decoy home, guardian join, new-phone recovery.

**Checks at 320, 360, 390, 430, 768, 1024 and 1440 px** (some screens use a subset):
- horizontal scroll;
- elements off screen;
- clipped text;
- controls covered by another element;
- nothing left under the bottom nav at the end of the page;
- touch targets under 24×24 px (WCAG 2.2 AA 2.5.8);
- axe-core 4.14.1, WCAG 2.2 A/AA rules, at 390 and 1440 px.

**Further checks:**
- keyboard Tab order with a visible focus ring;
- Parent mode at 150% and 200% text;
- a slow network (2 s latency, 50 kB/s);
- going offline and coming back.

**Found and fixed:**
- Home at 320 px scrolled sideways by 50 px: the four money buttons didn't wrap. They now use 2 columns below 400 px.
- PIN fields had no accessible name (axe "label", critical). They're now named "Everyday PIN" and "Duress PIN"; the owner-name input has a label.
- 8 switches had no accessible name (axe "aria-toggle-field-name", serious). Each is named after its setting.
- 5 QR codes had no text alternative (axe "svg-img-alt", serious). Each has a title.
- Buttons nested inside links (landing, stats, proof): links are now styled as buttons, which also fixed the 21 px tap target.
- Small tap targets brought to at least 24 px, most to 40–44 px:
  - 24 "Open the evidence" icons on /proof (16 px);
  - "Lost your phone?" (20 px);
  - "End drill" (16 px);
  - recovery "Back" (20 px);
  - landing nav links (20 px);
  - footer GitHub link (20 px).
- The landing code sample was a scroll box keyboards couldn't reach. It's now focusable and labelled.
- The scheduled-payment form squeezed its address field to 22 px at 320 px. It now stacks.
- Parent mode at 200% text overflowed by 31 px at 320 px ("Receive" and the naira line ran past their cards). Spacing now tightens below 400 px and long words wrap.
- Offline, the app said nothing. It now says "You're offline / Can't reach the network. The balance shown may be out of date…". The wording is the same in the decoy, and the notice clears itself on reconnect.

**Passed as is:**
- Every screen has a visible focus ring on every Tab stop.
- Under a slow network, a loading state shows.
- Skipped proof checks are visually distinct.
- Colour contrast passed axe on every screen checked (dark theme, the only one).

**Known measurement limits:**
- Switches are 32×18 px, but their real hit area, from a CSS `::after` inset, is 56×34 px. The audit counts the real area.
- Checkboxes count as their whole label.
- Elements under the fixed bottom nav are only flagged if they stay hidden at the end of the page.
- Controls under 44×44 px are counted but not failed, since 44 px is the AAA level. The most on any one screen: 27 on /proof, 22 in Rules (mostly text-size buttons inside cards).

## Part 3: languages

**Coverage:**
- 42 strings are translated into Pidgin, Yorùbá, Hausa and Igbo: home, send, the PIN screen, Parent mode and the language settings. The Copilot's explanations are also translated.
- Everything else (Rules/settings, guardian tools, proof, onboarding) is English in every language.
- The README and STATUS now say this, where they used to just say "5 languages".

**Layout:** home at 320 and 390 px passes in all five languages. Parent mode in Yorùbá passes at 150% and 200% text.

**Missing in every non-English language (shown in English):**
- `home.practiceGuardian` and `home.noGuardian`: new on Dec 30.
- `settings.mt`: the "Translations reviewed by native speakers" line itself.

**Pidgin strings identical to English:** these may be right in Pidgin, but need confirming:
- `send.title` ("Send"), `send.to`, `parent.helpDesc`, `parent.exit`, `settings.language`, `settings.parent`.

**Reviewed by:** you told me on Dec 25 that you'd reviewed the languages ("Reviewed the languages, good to go"). The project brief asks the README to list who checked each language. That list isn't in the README yet.

## Part 4: deployment status

| Part | Status |
|---|---|
| Contracts (testnet) | v0.3.2 from the attested release (Dec 29). No contract change in this review |
| API + keeper (Railway) | Dec 29 deploy; no backend change in this review |
| Web (Vercel) | Redeployed after this review (see the commit that adds this file); live `web:e2e` rerun after the deploy |
| GitHub | Pushed to `main` |

## Part 5: remaining limitations

- The v0.3.2 rules apply only to Lifeboats made from Dec 29 on. Settings shows which version an account runs, but the app offers no upgrade.
- Leaving practice mode for real needs an independent guardian whose addition has waited 48h, so no automated test runs it on-chain. `ux:audit` tests the screen in the exact state `leavePractice()` writes; the rule itself is unit-tested in `apps/web/test/practice.test.ts`.
- The automated review uses desktop Chrome with phone-sized windows and a virtual passkey. It doesn't test real phones, OS-level text scaling, screen readers in use, or real Face ID / fingerprint prompts.
- The relayer's faucet allows 10 new wallets per IP per hour (in memory). Running `ux:audit` and `web:e2e` many times in an hour hits it ("rate limit (faucet)"). It's a deliberate abuse limit, not a bug: restart the local API or wait an hour. It happened once during this review.
- Outside traction is zero. /stats separates our test accounts from outside ones.

## Part 6: needs a person

1. **Native-speaker check** of the 3 new strings in Pidgin, Yorùbá, Hausa and Igbo, and of the 6 Pidgin strings identical to English. Also add who reviewed each language to the README.
2. **Real phones:** a cheap Android (Chrome) and an iPhone (Safari). Do onboarding with a real passkey, the duress PIN, Parent mode, and the guardian join on a second phone.
3. **Screen reader:** VoiceOver (iOS) or TalkBack (Android) through onboarding, home, send and the guardian veto.
4. **OS large text:** Android font size at maximum and iOS Larger Text, in Parent mode.
5. **A real network drop:** airplane mode during a duress PIN, then reconnect. Check the real wallet shows frozen afterwards (`apps/web/test/duress.test.ts` covers the logic, not a real phone).
6. **First-time users:** two or three people who have never seen it (the 2-minute practice). Note where they hesitate. With consent, their words are the README's missing quotes.
7. **Countdown comprehension:** ask a tester what "waits 24h" and the countdown card mean, in their own words.
