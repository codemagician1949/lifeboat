# CLAUDE.md — LIFEBOAT

> **Crypto has no undo button. Lifeboat adds one.**
> A Stellar smart wallet:
> - Big transfers wait, and a guardian can veto them.
> - Under duress you can open a decoy wallet.
> - A rescue can only go to your own vault, and the keys that can rescue or change the rules are post-quantum (ML-DSA).

> **STATUS: FINAL.** On 2026-12-10 the user chose Lifeboat as our *only* entry for Stellar Hacks: Full Orbit.
> - No Fake Alert (`../Ideas/no-fake-alert-build-plan.md`) is **not** being built. Don't mix its features in.
> - Build exactly what this file describes.

This folder is the build home for our entry to **Stellar Hacks: Full Orbit** (DoraHacks, Stellar Development Foundation). Read this whole file before you write anything. `docs/BUILD-PLAN.md` is the longer design document. **If the two disagree, this file wins.**

---

## 0. Hard rules (read first, never break)

1. **Timing rule of the hackathon:** only work done during the hackathon is scored.
   - Submissions open **Dec 14, 2026, 17:00 UTC+1** (16:00 UTC). The deadline is **Dec 29, 2026, 21:00 UTC+1** (20:00 UTC).
   - **Before the window opens:** run `date -u` first. If it's before Dec 14 16:00 UTC, write **no project code and make no commits**. Do research only (read docs and source; collect answers for §3 in `docs/VERIFY.md` as notes, no code), then stop and tell the user.
   - **From Dec 14 16:00 UTC:** build freely.
2. **Git identity:** set local config before the first commit. (Changed by the user on 2026-12-14: the repo lives under `codemagician1949`, and commits use the same account.)
   - `git config user.name "codemagician1949"`
   - `git config user.email "278717673+codemagician1949@users.noreply.github.com"`
   - Before every push, check `gh auth status` and switch to `codemagician1949` if another account is active.
   - No "Co-Authored-By" or "Generated with Claude" lines in commits or PRs.
3. **No publish, deploy to Vercel, X posts or DoraHacks submission** without the user's explicit OK. Ask first.
   - Pushing to the `codemagician1949/lifeboat` GitHub repo is pre-approved (user, 2026-12-14). The repo is public.
4. **Testnet only.** Any mainnet transaction needs the user's explicit approval first.
5. **Never print, log or commit secrets** (private keys, seed phrases, API keys).
   - Keys live in files with chmod 600 outside the repo, or in a gitignored `.env`.
   - Commit `.env.example` with placeholders only.
6. **Don't touch `../Secureflow/`, `../OrbitWork/`, `../kairos/` or `../Ideas/`.** Reading them for patterns is fine; editing them isn't.
7. **Be honest.** Never claim something works if it doesn't. The README must say plainly what is unfinished or mocked: judges count anything they can't confirm as "not done", and the rules reward honesty.
8. **Pin and verify, don't guess.** Check versions (soroban-sdk, stellar-cli, OpenZeppelin stellar-contracts, @noble/post-quantum, oracle interfaces) against the current docs and crates.io / npm before using them. Record the chosen versions in `docs/VERSIONS.md`.

---

## 1. The hackathon (facts as of Dec 10, 2026)

**Prizes:** $10,000 in XLM across the top 10: $3,000 / $2,000 / $1,250 / $1,000 / $750, then $400 each for 6th–10th. The theme is open.

**What they require:**
1. A public GitHub repo with an honest README: what it is, who it's for, how to run it.
2. It runs on Stellar (testnet is fine), with contract IDs or transaction hashes included.
3. A "How to run" section with the single command that starts the demo. A live link also helps.

A video is optional, but we make one.

**Judging (out of 100). What actually runs counts more than what's claimed:**
- **Working product, 30:** does it build, run and do what the README says? Ties go to this score.
- **Innovation, 25:** new for Stellar, or a real twist on a known idea.
- **Market fit, 25:** who is it for, and would they use it?
- **Code quality, 20:** would another developer trust it and build on it?

Trying to game the judging disqualifies the project.

**Their Ideas tab lists "Quantum-safe account" and "Agent wallet with real limits" as prompts**, so many teams will build those. Lifeboat must never look like either one.
- **Don't lead with "quantum".** Lead with **undo, duress, rescue**. ML-DSA is the reason the rescue path can't be forged.
- **Don't build an agent that holds spending keys.**

Their "already built a lot" list includes x402 paywalls, agent registries, ZK KYC gates and proof-of-reserves. Avoid all of those.

**Existing work to respect and reuse, not copy-paste-claim:**
- Starseal, Perch and nido already provide ML-DSA *signers/verifiers* for OpenZeppelin smart accounts.
- Spending limits, timelocks and guardians are old ideas: Argent shipped them on Ethereum in 2019.
- **So the innovation we lead with is what's genuinely new:**
  1. The **duress PIN with a believable decoy wallet** plus a silent freeze.
  2. **Rescue that can only go to your own vault**: a guardian can never choose where your money goes.
  3. **Guardian veto with an AI explanation** (the Copilot).
- Limits and timelocks are the plumbing underneath. Spend the most polish on these three.
- **Reuse their ML-DSA signature format so they interoperate**, and credit them in the README.

**Stellar features we build on:**
- **Protocol 30 "Bell", CAP-87:** host functions `verify_sig_ml_dsa_44/65/87`.
  - Testnet since Nov 3, 2026; mainnet since Nov 23, 2026.
  - **A failed verification traps; there is no `false` return.** Design for it: a bad signature makes the whole call fail atomically.
- The secp256r1 / WebAuthn passkey verification already available in Soroban.
- The smart-account / custom-account model (`__check_auth`), and the OZ stellar-contracts smart-account framework / Smart Account Kit.
- Protocol 27 delegated auth and Protocol 28 shared executables. Only use these where they truly help; fleet upgrades are cut, see §9.
- Oracles: Reflector (SEP-40), RedStone and Chainlink, whichever are live on testnet.
- Stellar Registry, for publishing with a reproducible build and a "verified source" badge.

---

## 2. The product

### 2.1 The one promise (everything serves it; tests prove it)

> **The core promise: a guardian can never choose where your money goes, and big money never moves fast without a human check.**
>
> Every way money can leave a Lifeboat is listed below. **No other way exists**, and the property tests enforce this list.
> 1. **Instant**: a transfer the owner signed, within the rolling 24h USD cap (or the contact cap for contacts that are already active).
> 2. **Queued**: a transfer the owner created, executed after its tiered delay unless vetoed. It can also be **released early by guardian approval**, but only for a transfer the owner created (§5.9 A1 limits).
> 3. **Scheduled**: a recurring payment the owner set up through the delayed, vetoable admin path, paying only the committed recipient, amount cap and interval.
> 4. **Rescue**: started by a guardian, paying **only to the vault committed at setup** (changing the vault takes 48h and can be vetoed).
> 5. **Inheritance**: after 180 days of owner inactivity plus a 30-day wait the owner can veto, paying **only to the heir committed through the 48h path**.
>
> **The invariant behind every path:** every destination was chosen by the owner, either directly in a signed transfer or committed in advance through a delayed, vetoable path. A guardian can block, delay, rescue or release, but never pick a destination or an amount.

### 2.2 Who it's for
- **Remittance families (the widest market).** Parents at home receive USDC from children abroad, and they're the most exposed to scams, phone theft and forced transfers.
  - **"Your son in London is your guardian."**
- **The undo window catches more than robbery.** It also catches scam payments ("send it now, it's urgent") and wallet-draining approvals before they complete.
- **Dollar savers in Nigeria and other emerging markets:**
  - "one chance" robberies
  - kidnappings with forced transfers
  - phone snatching and SIM swaps
- **Wallets:** the SDK offers **"Protected mode for any Stellar wallet"**. This is our market-fit answer: we're an upgrade any wallet can add, not one more wallet app.

### 2.3 Pitch lines
- "Crypto has no undo button. Lifeboat adds one."
- "A guardian can never choose where your money goes."
- "Your guardian can block a transfer or rescue your money, but never redirect it."
- "The keys that can change the rules are the hardest to forge."

---

## 3. Verify on day 1, before you rely on anything (write the results to `docs/VERIFY.md`)

| # | Question | What depends on it |
|---|---|---|
| V1 | ML-DSA-65 host function: CPU and memory cost; whether a ~3.3 KB signature and ~1.9 KB public key fit transaction and resource limits; the exact call signature (`public_key, msg, signature, context`?) | Guardian, recovery and upgrade paths |
| V2 | Passkey (secp256r1/WebAuthn) check inside our custom `__check_auth`. Can we build on the OZ stellar-contracts smart account with custom policies, or do we need our own account? | Owner signing |
| V3 | Which oracles are live on **testnet**: contract IDs, interfaces, decimals, update frequency, asset coverage | Price guard |
| V4 | Can exchanges withdraw to C-addresses or muxed contract addresses? How do muxed contract addresses work today? | Receiving deposits |
| V5 | Fee sponsorship on testnet: our own fee-bump relayer vs OZ Relayer / Launchtube | No XLM needed |
| V6 | WebAuthn **PRF** extension support (iOS Safari, Android Chrome, desktop) to encrypt the guardian's ML-DSA key; the fallback if missing | Guardian key storage |
| V7 | The exact ML-DSA payload and signature format used by Perch, nido and Starseal | Interoperability |

**Gate (by the end of build day 2):**
- A guardian's ML-DSA-65 signature **vetoes a queued transfer** and **rescues funds to the vault**, on testnet, from a script.
- **If V1 fails** (too expensive or too large), stop and tell the user. The pre-agreed fallback is:
  - Guardians use **passkeys** for veto, freeze and rescue.
  - **ML-DSA is kept only for upgrades and rule changes**, which are rare.
  - The pitch is unchanged, because we never lead with "quantum".

---

## 4. Architecture and repo layout

**Rust workspace for the contracts; Bun + TypeScript monorepo for everything else.**

```
lifeboat/
├─ CLAUDE.md                 ← this file
├─ README.md                 ← judge-facing (see §8)
├─ AGENTS.md                 ← how an AI agent runs / tests the repo
├─ docs/
│  ├─ BUILD-PLAN.md          ← long design doc (reference)
│  ├─ VERIFY.md              ← day-1 answers (§3)
│  ├─ VERSIONS.md            ← pinned toolchain
│  ├─ THREAT-MODEL.md        ← attack → defence → test (§6)
│  ├─ ARCHITECTURE.md        ← diagram + flows
│  └─ DEMO-SCRIPT.md         ← video script
├─ contracts/                ← cargo workspace
│  ├─ lifeboat-account/      ← custom account + policy (core)
│  ├─ lifeboat-vault/        ← rescue destination, offline recovery key
│  ├─ price-guard/           ← multi-oracle median library/contract
│  ├─ lifeboat-factory/      ← deterministic deploy, NO authority after
│  └─ test-utils/            ← mock oracle, mock tokens, ML-DSA fixtures
├─ packages/
│  ├─ sdk/                   ← @lifeboat/sdk (TS)
│  └─ cli/                   ← `lifeboat` CLI (guardian offline signing, status)
├─ services/
│  ├─ relayer/               ← fee-bump sponsor, never holds user keys
│  ├─ indexer/               ← events → SQLite, REST for the app
│  ├─ alerts/                ← Telegram bot (+ WhatsApp later) + web push
│  ├─ keeper/                ← TTL extension, opt-in auto-execute
│  ├─ copilot/               ← Guardian Copilot (AI risk explainer)
│  └─ mcp/                   ← Lifeboat MCP server (late, small)
├─ apps/
│  └─ web/                   ← React + Vite + TS + Tailwind PWA (owner + guardian modes)
├─ scripts/
│  ├─ deploy-testnet.ts      ← resumable, writes deployments/testnet.json
│  ├─ demo-e2e.ts            ← replays the whole demo on testnet, saves tx hashes
│  └─ local-net.sh           ← stellar quickstart (local) for offline dev/tests
└─ deployments/testnet.json  ← contract IDs (committed)
```

**Defaults** (change only with a reason, recorded in `docs/VERSIONS.md`):
- Contracts: Rust, the latest stable soroban-sdk that supports protocol 30, and stellar-cli.
  - **Build on OpenZeppelin stellar-contracts (v0.8 or the current release; verify) smart accounts and policies** as the base, so our own code is the Lifeboat rules on top.
  - Use Scaffold Stellar / the Smart Account Kit where they fit.
  - Don't force in other 2026 features. The Noir and RISC Zero verifiers aren't needed here.
- Off-chain: Bun, TypeScript in strict mode, `@stellar/stellar-sdk`, `@noble/post-quantum` (ML-DSA), SQLite.
- Web: React 18, Vite, Tailwind, and PWA with push.
- Copilot model:
  - Use the Claude API with the latest models (`claude-sonnet-5-5` by default, `claude-opus-5-5` optional), key from `ANTHROPIC_API_KEY`.
  - **It must also work with no key**, falling back to a deterministic rule-based explainer, so judges can run everything without paying.

---

## 5. Component specs

### 5.1 `lifeboat-account` (the core; the most care goes here)

**Roles**
- **Owner:** a passkey (secp256r1). Optionally a second owner device.
- **Guardians:** 1–3 ML-DSA-65 public keys. **Any one** guardian can veto, freeze or rescue.
- **Freeze-only key:** held on the device. It can call `freeze()` and nothing else.
- **Vault:** an address committed at setup. It's the only place a rescue can send funds.

**`__check_auth`: DEFAULT DENY.** Inspect *every* auth context:

| Context | Rule |
|---|---|
| Token `transfer` (SAC / SEP-41) | Allowed only if the USD value plus `spent_24h` stays within `instant_cap_usd` **and** the account isn't frozen. Otherwise reject; the app uses `queue()` instead. |
| Transfer to an **active** saved contact | Uses `contact_cap_usd` (higher). A contact becomes active only 24h after being added. |
| `approve` / allowance | The **full allowance amount** counts against the cap. Unlimited or very large allowances are rejected. |
| Any other contract call | Allowed only if (contract, function) is on the allowlist, which is changed through the delayed admin path. Otherwise rejected. |
| Contract creation (deploy) contexts | Rejected. |
| Calls to the account's own admin functions | Follow their own rules (below). |

**Functions**
- `queue(asset, to, amount) -> id`: stores `{asset, to, amount, usd_at_queue, executable_after = now + delay, expires_at}` and emits `queued`.
- `execute(id)`: anyone may call it once `now ≥ executable_after`, provided the transfer wasn't vetoed or cancelled and the account isn't frozen. Emits `executed`.
- `cancel(id)`: owner only.
- `veto(id, guardian_index, sig)`: ML-DSA signature. Emits `vetoed`.
- `freeze(signer)`: a guardian (ML-DSA), the freeze-only key, or a second owner device.
  - Blocks **every** outflow except `rescue`. This includes instant, queued, early-approved and **scheduled payments, and inheritance**: all of them pause while the account is frozen and resume (scheduled payments) or stay pending (inheritance) after an unfreeze. Emits `frozen`. Tested.
- `unfreeze()`: needs the owner plus one guardian, **or** the owner alone after a 72h delay that any guardian can veto.
- `rescue(guardian_index, sig, assets[])`: moves the listed assets' full balances **only to `vault`**. Emits `rescued`.
- **Admin queue** (`propose_*` / `apply_*`, each vetoable by any guardian):
  - Change limits or delay: 48h.
  - Add a contact: 24h. Removing a contact is instant, because it only reduces risk.
  - Add a guardian: 48h.
  - Change the vault: 48h.
  - Change the allowlist: 48h.
  - **Upgrade the Wasm: 48h, and it also needs a guardian's ML-DSA signature.**
- `remove_guardian(i)`: 7 days. **The guardian being removed cannot veto it**, which prevents a rogue guardian from locking the account. This is safe because a rescue can only go to the vault.
- `propose_recovery(new_owner_key, guardian_index, sig)`: 7 days. The owner can veto from any device.
- Read-only views: `config()`, `pending()`, `spent_24h()`, `status()`, `admin_pending()`.

**ML-DSA payload (replay-proof):**
```
msg = SHA-256( "LIFEBOAT-v1" || network_passphrase_hash || contract_address
             || action_tag || action_params_xdr || guardian_nonce || expiry_ledger )
```
- Per-guardian nonces only go up.
- Reject the signature if `expiry_ledger` has passed.
- **Align with Perch/nido/Starseal where possible (V7)**, and document any difference.

**Rolling cap**
- 24 one-hour buckets in a ring buffer, holding USD values with 7 decimals.
- USD values come from `price-guard` at spend time.
- **Two separate ring buffers:** one for non-contact instant spends (`instant_cap_usd`) and one for active-contact spends (`contact_cap_usd`). A spend counts only against its own bucket.

**Storage and archival**
- Config lives in instance storage; pending items and proposals in persistent storage.
- **Extend the TTL on every state change.**
- Write a test that simulates near-expiry and restore.
- Document how to restore archived state.

**Events:** emit an event for every state change, with stable topic names, because the indexer depends on them.

### 5.2 `lifeboat-vault`
- To spend, it needs **two keys**: the offline ML-DSA recovery key plus the owner's passkey. An optional setting is the recovery key plus one guardian.
- No instant path. It is **never controlled by the phone alone.**
- Setup creates a **Recovery Kit**: a QR code plus words. The user must confirm 3 checks.

### 5.3 `price-guard`
**MVP (keep it simple and solid):**
- **USDC and EURC count as 1.0** (EURC uses a fixed EUR→USD rate from Reflector if available, otherwise 1.0, documented).
- **XLM is priced from Reflector** (SEP-40). Refuse the price if it's stale (older than N ledgers) or zero.
- **Every other token, and any refused price, counts as `+∞` USD**, so it always waits.

**Stretch:**
- Take the median of several oracles (Reflector, RedStone, Chainlink).
- Refuse if fewer than 2 prices are fresh or if they diverge by more than X%.

**Tests:** unit-test against a mock oracle covering stale, missing, extreme-decimal and zero values.

### 5.4 `lifeboat-factory`
- Deploys accounts deterministically with **salt = hash(owner key || hash of the full initial config)**: guardians, vault, caps, delays, heir.
- **`deploy` also requires the owner's passkey signature over that full initial config.**
- Without both, an attacker could deploy an account at the victim's predictable address first, with the attacker's vault and guardians (a front-running takeover).
- **Required test:** someone else tries to deploy using the victim's owner key with a different config, and it fails. The app checks that the deployed config matches what the owner signed before funding the account.
- **It keeps no admin, upgrade or pause power over the accounts it deploys.** A test proves this, and the README states it.

### 5.5 Decoy account
- The same Wasm with a decoy configuration: a small real balance, instant-only, its own passkey credential.
- **The contract never knows about "duress".** Duress is purely a client-side choice of which account to open.
- **It must look believable. An empty history looks fake.**
  - The keeper (opt-in) gives it a normal-looking history over time: small top-ups and small spends.
  - Prefer funding from a separate top-up source, not the main account, so there's no obvious on-chain link between the two. Document the trade-off.
  - The decoy home screen shows that history exactly the way the real one would.

### 5.6 Services
- **relayer:**
  - Simulates and fee-bumps transactions, then submits them.
  - Applies per-account rate limits.
  - **Never sees user keys.**
- **indexer:**
  - Reads Soroban RPC `getEvents` into SQLite.
  - REST endpoints: `/status`, `/pending`, `/history`, `/spent`.
- **alerts:** sends alerts on every `queued`, `admin_proposed`, `frozen`, `recovery_proposed` and duress signal.
  - Channels: a Telegram bot first, WhatsApp later, and web push to the guardian PWA.
  - Each alert carries a deep link to the guardian app.
- **keeper:** extends TTLs and runs `execute()` for transfers whose wait is over, when the owner has opted in.
- **copilot (Guardian Copilot):**
  - When a transfer is queued, it gives a risk score from 0–100, the reasons, and a recommended action, in plain English.
  - It works from on-chain history plus app context: new device, time of day, a never-seen-before recipient, the amount compared with the account's normal.
  - **It never signs a veto or rescue.**
  - Optional, opt-in: it may hold the **freeze-only** key and freeze when the score is very high. A hacked Copilot still can't move funds.
  - Ship an eval set (robbery, phone theft, a normal big payment, rent, a salary split) and report precision and recall in the README.
- **mcp (last, small):**
  - Read tools: `get_status`, `list_pending`, `get_policy`, `simulate_transfer` (answers "instant or waits?"), and `explain_transfer` (calls the Copilot).
  - Write tools: only `queue_transfer` and `propose_contact`, both of which go into the delay anyway.
  - **No tool can bypass the policy.** Describe it in one README line; it's never the headline.

### 5.7 Web app (one PWA, two modes)

**Owner mode:**
1. Onboard: create a passkey, deploy the account through the factory with fees sponsored, and pick the instant cap.
2. Invite a guardian with a link or QR code.
3. Set up the vault and print the Recovery Kit.
4. Home: balance, instant spending left today, and a "Protected by Lifeboat: transfers over $X wait 24h" badge.
5. Send: shows **Instant** or **Waits 24h**, with the reason.
6. Pending: countdown cards and a cancel button.
7. Contacts: adding one shows a 24h countdown.
8. Settings: every change reads "takes effect in 48h, guardians notified".
9. Duress PIN: set it up, choose the decoy balance, and test-drive it.
10. **"I've been robbed"**: freezes the account instantly from a second device.
11. Recovery.
12. Receive.

**Guardian mode:**
- Accepting an invite generates the ML-DSA-65 key in the browser. Encrypt it with the passkey PRF if available (V6), otherwise use a passphrase fallback, and always offer an exported backup.
- An inbox of alerts, each with the Copilot's explanation, and buttons for **Veto / Freeze / Rescue / Approve**.
- An air-gapped option: the CLI signs from a QR payload.

**Decoy mode:**
- The duress PIN opens the decoy account, which looks identical to the real home screen and holds a real, small balance.
- At the same time it silently signs `freeze()` with the freeze-only key and sends the duress alert.
- **Nothing in decoy mode reveals the main account.**

**Design:**
- Calm, trustworthy, mobile-first.
- Naira display alongside USD.
- Large tap targets.
- Works on a cheap Android phone.

### 5.8 SDK and CLI
- Pitch it as **"Protected mode for any Stellar wallet."**
- **`@lifeboat/sdk`:** builds auth entries, signs with a passkey, builds the canonical ML-DSA payload, reads the policy, and runs `simulate`.
- **`lifeboat` CLI:** guardian signing (online, or offline via QR), `status`, `queue`, and testnet setup.

---

### 5.9 Additional features (all in scope; each needs tests plus a row in the threat model)

**A. Safety-flow upgrades**
- **A1. Guardian early approval:** `guardian_approve(id, sig)` lets a guardian release a queued transfer immediately, for urgent rent or hospital bills. It only applies to a transfer the owner created; it can never change the destination or the amount. Limits, because "Mum, approve it now, it's urgent" is exactly the call a scammer or robber forces:
  - **Blocked for 24h after the last `freeze` or `unfreeze`, enforced by the contract.** The contract can't see a duress PIN (§5.5); the duress flow always sends a freeze, so this covers it. Unfreeze is included because a robber can force the owner and a guardian to unfreeze and then push for early approval.
  - **Above a set amount (default $1,000), it needs 2 guardians.** With only 1 guardian, transfers over that amount can never be released early; they always wait the full delay. The app shows this when choosing guardians ("Add a second guardian to allow early release of big payments"), and the README says so.
  - Before approving, the guardian app shows the Copilot explanation and a pressure warning: *"Is someone rushing you? Urgent requests to approve are the most common scam."*
- **A2. Tiered delays:**
  - Over the instant cap, up to $1,000: 24h.
  - Over $1,000: 48h.
  - Over $10,000: 72h.
  - The tiers are configurable through the admin queue.
- **A3. Tighten instantly, loosen slowly:**
  - Lowering limits, removing a contact, adding a delay, freezing and "travel mode" (temporarily lower limits) all take effect **instantly**.
  - Anything that loosens protection waits and can be vetoed.
  - This is a stated principle in the README, with tests.
- **A4. Alerts for the owner too:**
  - Every queued transfer and admin proposal alerts the owner's other devices as well as the guardians, so a thief's actions are seen at once.
  - The alert bot offers **/freeze**. This needs the freeze-only key, which the bot holds only if the owner opts in, the same as the Copilot.

**B. Money in and out (market fit for remittance families)**
- **B1. Remittance inflow:**
  - Receive USDC from other chains through **Circle CCTP** ("Deposit from any chain"), straight into a Lifeboat.
  - Demo story: *"Tunde in London sends $300 from Base; Mum's Lifeboat in Ibadan receives it; Tunde is her guardian."*
- **B2. Naira on/off-ramp via SEP-24 anchors:**
  - Top up and cash out to a Nigerian bank account through a Stellar anchor.
  - **A cash-out is just a transfer, so big ones wait and can be vetoed.** That's the real-world reason the undo window matters.
  - Verify contract-account web auth (SEP-45) and a testnet anchor first. If it's unavailable, use the SEP-24 test anchor and say so honestly.
- **B3. Exchange deposits:** muxed or contract deposit addresses (V4). If exchanges can't send to them, document the workaround.
- **B4. Scheduled payments:**
  - The owner sets a recurring payment (amount cap, recipient, interval) through the delayed admin path.
  - After that it executes on schedule without waiting.
  - Changing or adding one waits 48h. Cancelling is instant.

**C. Network effects**
- **C1. Shared scam radar:**
  - When a guardian vetoes and marks the recipient as a scam, the address is reported **in plain form** to a public `scam-radar` contract. It's a public address, so hashing would hide nothing. Every Lifeboat's Copilot then flags transfers to it.
  - It is **advisory only**: it can never block or move funds by itself.
  - **Sybil resistance:** one person can create many Lifeboats with themselves as guardian, so a per-reporter rate limit is not enough.
    - Weight each report by the **age and balance of the Lifeboat behind the veto**, and by how many *distinct, established* accounts reported it.
    - New or empty accounts count for close to nothing.
  - Reports **decay** over time.
  - A flagged address can file an **appeal**, which is shown next to the warning. This protects legitimate merchants.
  - Pitch line: **"Every veto protects everyone."**
- **C2. Inheritance switch:**
  - The owner commits an heir address. That change goes through the 48h admin path.
  - After 180 days with no owner activity (any signed action or a `heartbeat`), a guardian can start a transfer to the heir.
  - It waits 30 days and the owner can veto it.
  - **The vault is covered too.** After a rescue, money sits in the vault, which normally needs the owner's passkey plus the recovery key, and a deceased owner can't provide those.
    - The vault therefore has the same switch: after 180 days of owner inactivity, its "recovery key + one guardian" path, or a guardian alone after the 30-day owner-vetoable wait, can send funds **only to the same committed heir**.
    - Test it. If it isn't built, state the gap honestly in the README.
  - Answers "crypto dies with its owner".

**D. Built for real people (older parents especially)**
- **D1. Languages:** English, Nigerian Pidgin, Yoruba, Hausa, Igbo. Copilot explanations come in the reader's language.
  - Use professional-quality strings.
  - Mark any machine translation as such, and list who checked each language in the README.
- **D2. Parent mode:**
  - Large text and big buttons.
  - Fewer screens: just "Send", "Receive" and "Help".
  - The guardian can set it up remotely, with the owner's approval.
- **D3. Practice mode:**
  - A guided robbery-drill and phone-theft drill on testnet with fake money.
  - It teaches the duress PIN and the guardian response.
  - Judges can try the whole story in 2 minutes.

**E. Proof of quality and adoption**
- **E1. "Protected mode" integration:** a minimal sample wallet (Scaffold Stellar) adds Lifeboat protection using the SDK in under about 50 lines. The README shows the diff.
- **E2. Formal checks:** Kani (or a similar tool) proofs for the pure policy functions (rolling-cap arithmetic, tier selection, delay checks, no overflow), on top of the proptest and fuzzing.
- **E3. Public stats page:** value protected, number of vetoes, rescues and guardian response times, from the indexer. Always labelled "testnet" unless mainnet was approved.
- **E4. Mainnet (ask first):** a small mainnet deployment with real USDC, **only after the user explicitly approves**. Testnet stays the primary demo.

## 6. Security and quality (this is a security product; quality is the pitch)

`docs/THREAT-MODEL.md` must contain a table. **Every row needs a test that proves the defence, named in the table.** At minimum:

| Attack | What must stop it |
|---|---|
| Stolen, unlocked phone | Instant cap; big transfers wait; guardian veto or freeze |
| Leaked or coerced passkey | Same as above, plus the decoy duress mode |
| Forced transfer ("one chance") | Decoy wallet, silent freeze, guardian rescue |
| Many small payments | Rolling 24h USD cap |
| Junk or unpriced token drain | Unpriced tokens count as +∞, so they wait |
| Oracle manipulation: stale, divergent or a single bad feed | Median; freshness and spread checks; refuse means wait |
| Unlimited `approve` | Full allowance counts against the cap; unlimited is rejected |
| Malicious contract call | Default deny; delayed allowlist |
| Contact-add backdoor | 24h activation delay plus an alert |
| Rogue guardian tries to steal | Rescue goes only to the committed vault; no spend path |
| Rogue guardian locks the account | 7-day removal the guardian can't veto |
| Replayed or expired guardian signature | Nonce plus expiry ledger plus domain separation |
| Upgrade hijack | 48h delay plus guardian ML-DSA signature plus veto |
| Vault swap | 48h delay plus veto |
| Factory backdoor | Factory has no authority (tested) |
| Thief rescues to themselves | Vault fixed; vault needs the offline recovery key |
| State archival lockout | TTL extension, the keeper, a restore test |
| Relayer compromise | Relayer holds no keys; worst case is it refuses to sponsor |
| Compromised Copilot or MCP | Copilot holds at most the freeze-only key; MCP can only queue |
| Guardian early approval abused | Needs a guardian's signature (they're trusted for this); the owner is alerted; the Copilot explanation is shown first |
| Thief loosens limits or adds a scheduled payment | Loosening always waits and can be vetoed; only tightening is instant |
| Big naira cash-out under duress | A cash-out is a transfer, so it waits and can be vetoed |
| Fake scam-radar reports | Advisory only; weighted and rate-limited; never blocks or moves funds |
| Inheritance triggered while the owner is alive | 180 days of inactivity plus a 30-day wait the owner can veto |
| Bot holding the freeze-only key is compromised | Freeze can't move funds; opt-in; unfreezing needs the owner plus a guardian |
| Account front-running at deploy | Salt includes the config hash; deploy needs the owner's signature over the config; the app checks the config before funding |
| Guardian pressured to approve early | Blocked for 24h after a duress signal or freeze; 2 guardians needed above $1,000; pressure warning shown |
| Sybil scam-radar reports | Weighted by account age, balance and distinct reporters; decay; appeals; advisory only |
| Forced unfreeze, then a push for early approval | Early approval blocked for 24h after any freeze or unfreeze (contract-enforced) |
| Scheduled payments or inheritance draining a frozen account | Freeze pauses every outflow except rescue (tested) |
| Heir locked out of the vault | The vault has its own inheritance switch, paying only the committed heir |

**Test layers (all in CI):**
1. **Unit tests** for every function and every rejection branch.
2. **Property tests (proptest).** Generate random action sequences and assert the invariants:
   - (a) The balance only drops through the five listed exits (§2.1), and each one pays only an owner-chosen destination (signed directly, or committed through the delayed path).
   - (b) **Each rolling bucket stays within its own cap:** instant spends to non-contacts ≤ `instant_cap_usd`, and instant spends to active contacts ≤ `contact_cap_usd`. They're tracked in **separate rolling 24h buckets**.
   - (c) No guardian action can choose a destination or an amount: rescue goes only to the vault; inheritance only to the committed heir; early approval only releases an owner-created transfer unchanged.
   - (d) Admin changes never apply before their delay or after a veto.
3. **Fuzzing (cargo-fuzz)** of auth-context handling and payload decoding.
4. **Cost and budget tests**: the worst-case `__check_auth`, ML-DSA verification, and the oracle median. Record the numbers in the README.
5. **TS tests** for the SDK payload builder: it must match the contract byte for byte, using shared test vectors.
6. **End-to-end on testnet.** `scripts/demo-e2e.ts` replays every demo scene and saves the tx hashes to `deployments/testnet-demo.json`.
7. **CI:** `cargo fmt --check`, `clippy -D warnings`, `cargo test`, a Wasm size check, a reproducible build, `bun test`, `tsc --noEmit`, lint.

**Honest limits** (put these in the README):
- Network transaction signatures are still Ed25519, so this doesn't make Stellar itself post-quantum.
- Queued transfers are visible on-chain.
- Urgent big payments need a contact or guardian approval.
- Duress mode protects funds, not people. Say it with care: hand over the decoy; don't resist.

---

## 7. Build order

Each step must be done and tested before the next starts.

1. **Day-1 checks (§3)** and the **gate**: guardian ML-DSA veto and rescue on testnet from a script.
2. `lifeboat-account` core: queue, execute, cancel, veto, freeze, rescue, the vault commitment, unit and property tests.
3. `price-guard` MVP (USDC/EURC at 1, XLM from Reflector, everything else waits), wired into the cap, with mock-oracle tests.
4. Full default-deny `__check_auth`: approve, allowlist, contacts. Fuzz it.
5. Admin queue: limits, contacts, guardians, vault, upgrade with ML-DSA. Then removal and recovery.
6. `lifeboat-vault`, `lifeboat-factory`, decoy config. Deploy script, then `deployments/testnet.json`.
7. SDK and CLI, with shared test vectors.
8. Relayer, indexer, alerts (Telegram), keeper.
9. Web app, owner mode. Then guardian mode. Then decoy mode.
10. Guardian Copilot and its eval set.
11. `demo-e2e.ts` passing on testnet. README, THREAT-MODEL and ARCHITECTURE docs.
12. **Phase B: the full feature set. All of it is in scope; nothing here is optional.** Build it in this order once steps 1–11 are solid:
    1. Guardian **early approval** plus **tiered delays**, and the **"tighten instantly, loosen slowly"** rule (§5.9 A1–A3).
    2. **Owner alerts on every device** and a **self-freeze command from the alert bot** (A4).
    3. **Multi-oracle median price guard** (§5.3 stretch, now required).
    4. **Remittance inflow**: "Your son in London sends; Mum's Lifeboat receives." Circle **CCTP** deposits from other chains, plus the receive/QR flow (B1).
    5. **Naira cash-out and top-up via SEP-24 anchors**. Withdrawals go through the same policy, so big withdrawals wait (B2; verify SEP-45 / contract-account web auth first).
    6. **Exchange deposit addresses** (muxed or contract addresses, if V4 says yes) (B3).
    7. **Scheduled payments** (rent, school fees), set up through the delayed admin path (B4).
    8. **Shared scam radar**: every veto can protect everyone (C1).
    9. **Inheritance switch**: after 180 days of inactivity, funds go to a committed heir after a delay (C2).
    10. **Languages and accessibility**: English, Nigerian Pidgin, Yoruba, Hausa and Igbo; a large-text "Parent mode"; Copilot explanations in the user's language (D1–D2).
    11. **WhatsApp alerts** alongside Telegram and web push (A4).
    12. **Practice mode**: a guided sandbox on testnet so new users (and judges) can try a robbery drill safely (D3).
    13. **"Protected mode" integration demo**: drop the SDK into a Scaffold Stellar sample wallet, to prove other wallets can adopt it in minutes (E1).
    14. **MCP server** (§5.6).
    15. **Stellar Registry** verified-source badge, plus a reproducible build.
    16. **Formal checks on the policy math** with Kani (or a similar tool) for the rolling cap, the tier selection and the delay comparisons (E2).
    17. **Public stats page**: value protected, transfers vetoed, rescues and median response time, all from the indexer (testnet numbers, clearly labelled) (E3).
    18. **Optional mainnet deployment.** Only with the user's explicit approval, and with small amounts (E4).

**Definition of done for every feature:**
- Code and tests are in.
- It runs on testnet.
- The README is updated.
- Any new attack surface gets a row in the threat model.

---

## 8. Deliverables (the judges' checklist)

**README.md first screen (before any scrolling):**
- The one-liner.
- A 30–60 second GIF.
- The live demo link (only once approved).
- A **"Check it in 2 minutes"** box with the testnet contract IDs, stellar.expert links to the key demo transactions, and the single run command.

**Then, in this order:**
1. The one-line pitch again, with what's new: decoy duress, vault-only rescue, the explained veto.
2. The problem, told with the "one chance" story.
3. What Lifeboat guarantees: the **five owner-chosen exits** (§2.1) and the invariant **"a guardian can never choose where your money goes"**.
4. **How to run.**
   - One command, `bun run demo`, starts the local net or uses testnet, deploys or uses the deployed contracts, and opens the app.
   - List the env vars, with no secrets.
5. A live link (only once the user has approved deploying it).
6. A table of testnet contract IDs, plus links to demo tx hashes on a Stellar explorer.
7. Architecture diagram.
8. A summary of the threat model, linking to `docs/THREAT-MODEL.md`.
9. Test and cost numbers.
10. **What's not done or mocked (honest).**
11. Credits: Perch, nido and Starseal (ML-DSA format); OpenZeppelin; the oracle providers.

**Also required:**
- **AGENTS.md:** the exact commands **with their expected output**, so AI-assisted judges can run it.
- **`make verify`** (or `bun run verify`): runs every test and replays the testnet demo flow, ending with a clear PASS/FAIL summary.
- **Repo hygiene:**
  - A fresh repo created on Dec 14 after 17:00 UTC+1, with commits every day of the build.
  - A **"Reused libraries"** section listing every dependency and pattern we reused.
  - Never claim past wins or prior work that isn't true.
- **Real user evidence:**
  - The user shows the flow to real people (a Lagos meetup, families receiving remittances, savers).
  - The README includes 3–5 **genuine, attributed (or consented anonymous) quotes**.
  - **Never invent quotes.**
- **A 3-minute demo video**, recorded by the user in their own voice. The script goes in `docs/DEMO-SCRIPT.md`:
  1. 0:00 Hook: "Crypto has no undo button."
  2. Mum onboards in Parent mode, in Yoruba, with a passkey. Her son Tunde in London becomes her guardian, and she prints the Recovery Kit. Tunde sends $300 from another chain over CCTP and it lands in her Lifeboat.
  3. A coffee payment is instant.
  4. **One chance:** a robber forces a transfer. The duress PIN opens the decoy, real money lands and the robber leaves. The guardian's phone buzzes with the Copilot explanation: Veto, then Rescue to the vault.
  5. **Phone thief:** tries to add himself as a contact, which waits 24h. Tries a junk token, which waits. Tries to swap the guardian, which waits and gets vetoed.
  6. Threat-model page and tests passing.
  7. Optional quick hits if time allows:
     - A scam veto feeding the shared scam radar ("every veto protects everyone").
     - A big naira cash-out that waits.
     - The integration diff for "Protected mode".
  8. Close: "A guardian can never choose where your money goes." Keep the whole video under 3 minutes, so cut quick hits before cutting the core story.
- A draft X thread and a draft DoraHacks BUIDL text, in `docs/`. **The user posts and submits them.**

---

## 9. Scope decisions already made (don't reopen them)

- **Cut: agent session keys** (the crowded prompt, and more attack surface).
- **Cut: fleet upgrades** (they contradict "no central backdoor").
- **Cut: a lying "Sent ✓" screen.** Duress uses a real decoy account.
- **The AI is the Guardian Copilot, which advises only and holds at most a freeze-only key.** It is not a spending agent.
- **The MCP comes late, is small, and can only queue or propose.**
- **Don't pitch "quantum-safe wallet".** The pitch is undo / duress / rescue.

---

## 10. When the build is done

The user will bring the parent session back to **grade** this repo against §1 judging, §6 quality and §8 deliverables. Before declaring the build done, leave `docs/STATUS.md` covering:
- what works, with proof (tx hashes, test counts);
- what's partial;
- what's mocked;
- known bugs;
- exactly how to run everything.

Stop and ask the user before any push, deploy, post or mainnet action.
