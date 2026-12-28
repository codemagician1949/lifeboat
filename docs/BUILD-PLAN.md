> **Note (2026-12-10):** this is the original long design document, kept for background. Later decisions supersede it where they differ:
> - five owner-chosen exits
> - the factory front-running fix
> - the simplified price guard as MVP
> - Phase B features
> - the anti-pressure rules
>
> Wherever the two differ, the README, `docs/VERSIONS.md` and `docs/STATUS.md` describe what was built.

# LIFEBOAT: complete build plan
*"Crypto has no undo button. Lifeboat adds one."*
Stellar Hacks: Full Orbit. Code starts Dec 14, 17:00 (only work done during the hackathon counts). This is a design document, not code.

The promise, in one line. Funds can leave a Lifeboat in only three ways:
1. **Instantly**, under a rolling USD daily cap.
2. **After a waiting period** that a guardian can veto.
3. **By a rescue** to the vault you committed to.

Every component and every test exists to keep that sentence true.

---

## 0. Things to verify on day 1 (before building on them)
| # | Question | Why it matters |
|---|---|---|
| V1 | Cost and limits of the ML-DSA-65 host function: CPU budget, and fitting a ~3.3 KB signature plus a ~1.9 KB public key into a transaction | The guardian, recovery and upgrade paths all depend on it |
| V2 | Passkey (secp256r1/WebAuthn) verification inside `__check_auth`; whether the OZ stellar-contracts smart-account framework or the Smart Account Kit fits a custom policy | Owner signing |
| V3 | Which oracles are live on testnet (Reflector, RedStone, Chainlink), their interfaces (SEP-40), decimals and update frequency | The price guard |
| V4 | Whether exchanges can withdraw to C-addresses or muxed contract addresses | Funding a Lifeboat |
| V5 | Fee sponsorship: fee-bump relayer vs OZ Relayer / Launchtube on testnet | "No XLM needed" |
| V6 | WebAuthn PRF extension support (to encrypt the guardian's ML-DSA key with a passkey) on iOS, Android and desktop | Guardian key storage |
| V7 | ML-DSA signature format and payload of Perch, nido and Starseal | Interoperability: reuse their format instead of inventing one |

---

## 1. Smart contracts (Rust / Soroban)

### 1.1 `lifeboat-account`: the custom account (core)
**Signers / roles**
- **Owner:** a passkey (secp256r1). Optionally a second owner device.
- **Guardians:** 1–3 ML-DSA-65 public keys. Any one can veto, freeze or rescue.
- **Freeze-only key:** held on the device (Ed25519 or a passkey). It can only call `freeze()`.
- **Recovery key:** an offline ML-DSA key controlling the vault (see 1.2).

**`__check_auth` policy: default deny.** Look at every auth context:
- **Token `transfer`** (SAC or SEP-41):
  - Allowed if the USD value of the transfer plus what's already been spent in the rolling 24 h stays within the cap, AND the account isn't frozen.
  - Otherwise rejected. The app then uses `queue()`.
- **Transfer to a saved contact:** a higher cap, but contacts become active only 24 h after being added.
- **`approve` / allowance:** always counts the *full allowance* against the cap. Unlimited approvals are rejected, which closes the drain-by-allowance route.
- **Any other contract call** (swaps, DeFi, unknown contracts): an allowlist of contracts and functions, added through the delayed admin path. Everything else is rejected.
- **Contract-creation contexts:** rejected.
- **Calls to the account itself** (admin functions): they follow their own rules below.

**Functions**
- `queue(transfer) -> id`
  - Records the asset, amount, destination, `executable_after` (now + delay) and `expires_at`.
  - Emits an event.
- `execute(id)`: anyone can call it once the delay has passed, if the transfer wasn't vetoed and the account isn't frozen.
- `cancel(id)`: the owner can cancel their own queued transfer.
- `veto(id, guardian_sig)`: any guardian, using an ML-DSA signature.
- `freeze(sig)`: a guardian, the freeze-only key or a second owner device.
  - Stops every outflow except rescue.
- `unfreeze()`: needs the owner plus one guardian, OR the owner alone after a 72 h delay that any guardian can veto.
- `rescue(guardian_sig)`: moves every listed asset **only to the committed vault**.
- **Admin queue (48 h, vetoable):**
  - change limits
  - add or remove a contact (24 h)
  - add a guardian
  - change the vault
  - change the allowlist
  - **upgrade** (also needs a guardian's ML-DSA signature)
- `remove_guardian`: 7 days, and the guardian being removed **cannot** veto it. This prevents deadlock, and it's safe because a rescue can only go to the vault.
- `propose_recovery(new_owner, guardian_sig)`: 7 days; the owner can veto from any device.
- `heartbeat()`: stretch, for the inheritance switch.
- Read-only views: `config()`, `pending()`, `spent_24h()`, `status()`.

**ML-DSA signed payloads (replay protection)**
The guardian signs `SHA-256(domain || network_passphrase || contract_id || action || params || nonce || expiry_ledger)`.
- The domain string is `"LIFEBOAT-v1"`.
- Nonces increase per guardian.
- Expired signatures are rejected.
- A failed check traps (the P30 behaviour), so the call fails atomically.

**Rolling cap**
- Spending is tracked in fixed time buckets (for example 24 one-hour buckets in a ring buffer). Values are in USD with 7 decimals.
- Values come from the price guard (1.3) at the moment of spending.

**Storage and archival (Soroban-specific robustness)**
- Config lives in instance storage.
- Pending transfers and admin proposals live in persistent storage.
- Every state-changing call extends the TTLs.
- A keeper job (2.4) tops up the TTLs.
- The README documents the restore path for archived state.

**Events**
Every action emits one, so the indexer and the alerts can follow everything: `queued`, `executed`, `vetoed`, `frozen`, `unfrozen`, `rescued`, `admin_proposed`, `admin_applied`, `recovery_proposed`, `guardian_removed`.

### 1.2 `lifeboat-vault`: where rescues go
- A minimal account that needs **two keys** to spend: the offline ML-DSA recovery key (paper or QR kit) and the owner's passkey. Alternatively, the recovery key plus one guardian.
- No instant-spend path.
- It is **never controlled by the phone alone**, so a thief holding the phone can't reach rescued funds.

### 1.3 `price-guard`: multi-oracle library (or contract)
- Adapters: Reflector (SEP-40), plus RedStone and Chainlink where they're live (V3).
- Normalise decimals and use the median.
- **Reject** a price if it's stale, if fewer than 2 prices are fresh, or if they diverge by more than X%.
- **A token with no price, or a refused price, counts as infinite value.** That transfer always has to wait.
- USDC is pinned at 1.0, with a sanity band against the oracles.

### 1.4 `lifeboat-factory`: deploys the accounts
- Deterministic deploy (salt = owner key hash) that sets the initial config.
- **It has no authority over deployed accounts.** It can't upgrade them, pause them or touch them. That gets stated explicitly and tested.

### 1.5 Decoy account
- The same account Wasm with a "decoy" config: a small balance, instant-only, no guardians needed.
- Its own passkey credential.
- To the chain, it's just another account. The contract never needs to know about duress.

---

## 2. Off-chain services

### 2.1 Relayer (fee sponsorship)
- Simulates transactions, fee-bumps them, submits them and tracks their status.
- **It never holds user keys.**
- Per-account rate limits and abuse protection.

### 2.2 Indexer
- Follows the contract events through Soroban RPC `getEvents` and stores them in SQLite or Postgres.
- Serves: pending transfers, countdowns, history, and spending against the cap.

### 2.3 Alert service
- **Telegram bot** first, then WhatsApp (Handova pattern, freshly written), and web push for the guardian app.
- What triggers an alert:
  - a transfer is queued
  - an admin change is proposed
  - the account is frozen
  - a recovery is proposed
  - a decoy-mode duress signal arrives
- Each alert includes a one-tap deep link to review the event in the guardian app.

### 2.4 Keeper
- Extends TTLs and runs `execute()` for transfers whose delay has passed, if the owner opted in.
- Watches for anything about to be archived.

### 2.5 Guardian Copilot (the AI agent: advises, never holds keys)
- When something is queued, it explains the risk to the guardian in plain language, using on-chain history plus the app's context. Example: *"$1,800 to an address never seen before, 9× this account's normal size, created 2 minutes after a new device signed in, at 2:14 am. Similar patterns: forced-transfer robbery. Recommend: Veto."*
- Outputs a risk score and reasons, with a recommended action.
- **It cannot sign a veto or a rescue.** A human guardian does that.
- Optional, opt-in: give it the **freeze-only** key so it can freeze on a very high score. Freezing can never move funds, so even a compromised agent can't steal.
- It is tested against a labelled set of scenarios (robbery, phone theft, a normal large payment, rent) and the README reports the results.

### 2.6 Lifeboat MCP server (developer and assistant integration; build late)
- **Read tools:**
  - `get_status`
  - `list_pending`
  - `explain_transfer` (calls the Copilot)
  - `get_policy`
  - `simulate_transfer`, which answers "would this go through instantly or wait?"
- **Write tools (all safe by design):**
  - `queue_transfer`: it goes into the delay anyway.
  - `propose_contact`: it goes into the admin queue anyway.
- **No tool can bypass the policy.** The MCP is just another client of the contract.
- Value: wallets and AI assistants (Claude, Raven MCP users) can integrate Lifeboat. It also shows why Lifeboat makes AI assistants safe to give a wallet to: anything big still waits for a human guardian. We say this in one line; it is **not** the headline.

---

## 3. Apps (PWA, one codebase, two modes)

### 3.1 Owner app
1. **Onboarding**
   - Create a passkey, then deploy the account through the factory with fees sponsored.
   - Pick a USD cap, with a sensible default.
2. **Guardian invite**: share a link or QR code. Shows each guardian's status.
3. **Vault setup**
   - Generate the offline ML-DSA recovery key and print a **Recovery Kit** (QR plus words).
   - The user must type back 3 checks.
   - The vault is deployed.
4. **Home**
   - Balance and today's instant spending left.
   - "Protected by Lifeboat" badge.
5. **Send**
   - Shows whether a transfer goes **instant** or **waits 24 h**, with the reason.
   - A queued transfer gets a countdown card.
6. **Pending**: a list with countdowns, cancel buttons and veto status.
7. **Contacts**: adding one takes 24 h, with the countdown shown.
8. **Settings**
   - Every change shows "takes effect in 48 h; your guardians are notified".
9. **Duress PIN setup**
   - Pick the decoy balance.
   - Test-drive decoy mode.
10. **"I've been robbed"**: a big red button on a second device. It freezes immediately.
11. **Recovery**: the lost-phone flow, driven by the guardian, with a 7-day wait.
12. **Receive**: an address or QR code; an exchange deposit address if V4 passes.

### 3.2 Guardian app
- Accepting an invite generates an ML-DSA-65 key in the browser (@noble/post-quantum).
  - It's stored encrypted, using the passkey PRF (V6), with an exported backup.
- **Alerts inbox** with the Copilot's explanation, then **Veto / Freeze / Rescue / Approve**.
- Air-gapped option: a CLI that signs ML-DSA from a QR payload.

### 3.3 Decoy mode
- The duress PIN opens the decoy account. It looks exactly like the real home screen, and its balance is real and small.
- It silently signs `freeze()` with the freeze-only key and sends the duress alert.
- No trace of the main account is shown anywhere in decoy mode.

### 3.4 Public pages
- Landing page (with the demo video).
- A **Threat model** page.
- A verified-source badge (Stellar Registry, reproducible build).
- Contract IDs and transaction hashes.

---

## 4. SDK and CLI
- **`@lifeboat/sdk`** (TypeScript): build auth entries, sign with a passkey, build canonical ML-DSA payloads, read the policy, run `simulate`.
- **`lifeboat` CLI**: guardian signing (online, or offline by QR), status, queue, and testnet faucet setup.
- Published so other wallets (Varial, LOBSTR, any Soroban app) can embed the policy.

---

## 5. Security and quality (the code-quality 20 points, and it's a security product)
- **Threat model table.** Each row is attack → what stops it → which test proves it:
  - stolen phone
  - leaked passkey
  - forced transfer
  - junk-token drain
  - unlimited approve
  - malicious contract call
  - contact-add backdoor
  - rogue guardian
  - guardian deadlock
  - oracle manipulation (stale or divergent prices)
  - signature replay
  - expired signature
  - upgrade hijack
  - factory backdoor
  - archived state
  - relayer compromise
  - a compromised Copilot
  - a compromised MCP client
- **Invariant and property tests (proptest)** that check the one-line promise:
  - No sequence of actions moves funds outside the three allowed paths.
  - The 24 h spend never exceeds the cap.
  - A guardian can never send funds anywhere except the vault.
- **Fuzzing** (cargo-fuzz) of the auth contexts and of payload parsing.
- **Cost tests:** CPU and memory budgets for the worst-case `__check_auth`, ML-DSA verification, and the oracle median.
- **End-to-end scripts on testnet** that replay the whole demo, with saved transaction hashes.
- **CI:** fmt, clippy, tests, Wasm size, reproducible build.
- **Honest README section** on what this doesn't protect against:
  - network Ed25519 isn't post-quantum
  - pending transfers are visible on chain
  - urgent large payments need guardian approval
- **Mainnet:** optional and small, only if the user approves (asked first). Testnet is enough for the rules.

---

## 6. Deliverables for submission
- A public repo:
  - a clear README with a one-command "How to run" and an AGENTS.md
  - an architecture diagram
  - the threat model
  - contract IDs and transaction hashes
- A live demo link (Vercel).
- A 3-minute video in the user's real voice. Scenes:
  1. Onboarding.
  2. Coffee is instant.
  3. One chance → decoy → guardian buzz with the Copilot's explanation → rescue.
  4. Phone thief: a guardian change gets queued, and the junk token waits.
  5. Threat-model page plus tests passing.
- An X thread, and a DoraHacks BUIDL page.

---

## 7. Agent and MCP: verdict
- **The Guardian Copilot is worth building.** It solves Lifeboat's real weak spot: a guardian woken at 2 am who has to decide in seconds. It makes the demo's emotional peak (the buzz) smarter, and it never holds keys that can move money.
- **The MCP: build it late, keep it small.** It costs little because it's just another client, and it helps on "would another dev build on it". Mention it in one line; never lead with it.
- **Not built:** an agent that holds spending keys (the crowded "agent wallet" prompt, and a new way in for attackers).
