# Lifeboat

**Crypto has no undo button. Lifeboat adds one.**

A Stellar smart wallet for families. Big transfers wait, and someone you trust can stop them. A duress PIN opens a real decoy wallet and silently freezes the real one. And if the worst happens, your money can only be rescued to **your own vault**: a guardian can never choose where it goes.

<p align="center">
  <img src="docs/screenshots/home.png" width="200" alt="Wallet home" />
  <img src="docs/screenshots/send-waits.png" width="200" alt="Send: waits 24h" />
  <img src="docs/screenshots/guardian-copilot.png" width="200" alt="Guardian with Copilot" />
  <img src="docs/screenshots/decoy-home.png" width="200" alt="Decoy wallet" />
</p>

> ### Check it in 2 minutes
> - **Live app (testnet):** https://lifeboat-theta.vercel.app → *Try the 2-minute practice*. It creates a real Lifeboat on testnet with a passkey, funded with practice XLM. No wallet or XLM needed.
> - **Live API:** https://api-production-49a0475c.up.railway.app/health
> - **Run it yourself:** `bun install && bun run demo` (local app + API against the deployed testnet contracts)
> - **Replay every scene on testnet:** `bun run demo:e2e` (22 scenes, ~2 min, writes tx hashes to `deployments/testnet-demo.json`)
> - **Key transactions** (stellar.expert, testnet):
>   [guardian ML-DSA-65 veto](https://stellar.expert/explorer/testnet/tx/b8522c592fb1a841ff7d4e0b3292115f8ee27c0b2f401065c49984623b430c08) ·
>   [decoy pays the robber](https://stellar.expert/explorer/testnet/tx/1dbc532778ffd544941979f6e64f98021959fe159ffb545ecf05cf1013242ef5) ·
>   [silent freeze](https://stellar.expert/explorer/testnet/tx/4857fd2c15aa3ba8bbac4324a8cf9b8da573b194ca811fa7d736afe5c3ccea66) ·
>   [rescue to the vault](https://stellar.expert/explorer/testnet/tx/2180e380235d6edb0dc47a31f0ee3314b1a7eead58b32fb8d75a2b4264078c55) ·
>   [early release of urgent rent](https://stellar.expert/explorer/testnet/tx/b6a3f2c6eadeba0b311ef42832268541a59ab7e9270819e98d9770461cf656a1)
> - **Factory:** [`CBIH7Z5B…WZRU`](https://stellar.expert/explorer/testnet/contract/CBIH7Z5BU5JCRHKGNGPNB2VO467AXGC4QEW32SOFHB35VCJE46NQWZRU) (full table below)

---

## What's new

Spending limits, timelocks and guardians are old ideas (Argent shipped them on Ethereum in 2019). Lifeboat builds on them and adds three things:

1. **A duress PIN with a believable decoy.** Under threat, the PIN opens a *real*, funded second account that looks identical and really pays. At the same moment the phone signs `freeze()` with a freeze-only key. The robber sees a normal wallet; the real money can't move. The contract never knows about "duress". It's purely which account the app opens.
2. **Rescue that can only go to your own vault.** A guardian can veto, freeze, rescue or release, but **never choose a destination or an amount**. Rescue pays only the vault committed at setup; the vault itself needs two keys (an offline recovery key plus the owner's passkey).
3. **A veto you can understand.** When a transfer is queued, the guardian sees the **Guardian Copilot**: a 0–100 risk score, the reasons, and a recommended action in English, Nigerian Pidgin, Yorùbá, Hausa or Igbo. It advises only. It holds no keys.

The keys that can rescue or change the rules are **ML-DSA-65** (Protocol 30, CAP-87). Rescue is the most powerful path, so it uses the signature that's hardest to forge.

## The problem

In Lagos, "one chance" is a bus that isn't a bus. Once you're inside, they take your phone, unlock it, and make you send everything. Crypto makes it worse: a transfer is final in five seconds.

Remittance families are the most exposed. A son in London sends dollars home; his mother receives USDC on a phone, and that phone can be snatched, SIM-swapped, or used under force. Scam calls ("send it now, it's urgent") work the same way.

Lifeboat gives that money a pause, a person who can say "stop", and a place it can always be rescued to.

## What Lifeboat guarantees

**A guardian can never choose where your money goes, and big money never moves fast without a human check.**

Money can leave a Lifeboat only in these five ways. No other way exists, and property tests enforce it (`money_only_leaves_to_owner_chosen_destinations`).

| # | Exit | Who chose the destination |
|---|---|---|
| 1 | **Instant**: within the rolling 24h USD cap (separate cap for contacts active ≥ 24h) | Owner, signed |
| 2 | **Queued**: waits 24h / 48h / 72h by size, vetoable; can be released early by guardians | Owner, signed |
| 3 | **Scheduled**: recurring payment set up through the 48h vetoable admin path | Owner, committed in advance |
| 4 | **Rescue**: started by a guardian | The vault committed at setup (changing it takes 48h, vetoable) |
| 5 | **Inheritance**: after 180 days of inactivity + a 30-day owner-vetoable wait | The heir committed via the 48h path |

**Tighten instantly, loosen slowly.** Lowering limits, removing a contact or freezing applies at once. Anything that loosens protection waits 48h and any guardian can veto it.

## How to run

Needs [Bun](https://bun.sh) ≥ 1.4. Contracts additionally need Rust 1.91+ and `stellar-cli` 30.

```bash
bun install
bun run demo          # API + web app on http://localhost:5173, using the deployed testnet contracts
```

No keys required: the API creates a throwaway testnet relayer key and funds it from friendbot, and the Copilot falls back to its rule-based explainer when `ANTHROPIC_API_KEY` is unset.

| Command | What it does | Expected |
|---|---|---|
| `bun run verify` | fmt, clippy, all Rust + TS tests, web build, testnet replay | `PASS: all 7 steps` |
| `bun run demo:e2e` | 22 demo scenes on testnet from a script | `PASS: 22 scenes on testnet` |
| `API_URL=https://api-production-49a0475c.up.railway.app bun run services:e2e` | relayer, indexer, alerts, Copilot | `PASS: 12 backend checks` |
| `WEB_URL=https://lifeboat-theta.vercel.app API_URL=… bun run web:e2e` | real browser + virtual WebAuthn passkey | `PASS: 8 browser checks` |
| `cargo test --workspace` | contracts, property tests, shared vectors | 98 passed |
| `bun run lifeboat --help` | guardian CLI (incl. air-gapped QR signing) | |

Environment variables (all optional; see `.env.example`): `RELAYER_SECRET` (testnet fee-payer), `ANTHROPIC_API_KEY` (Copilot wording via Claude), `COPILOT_MODEL` (default `claude-sonnet-5-5`), `TELEGRAM_BOT_TOKEN`, `TELEGRAM_BOT_NAME`, `APP_URL`, `CORS_ORIGIN`, `INDEXER_DB`, `PORT`; web: `VITE_API_URL`, `VITE_NGN_PER_USD`.

## Live deployment

| | URL |
|---|---|
| Web app (Vercel) | https://lifeboat-theta.vercel.app |
| API (Railway: relayer, indexer, alerts, keeper, Copilot) | https://api-production-49a0475c.up.railway.app |
| Public stats (testnet) | https://lifeboat-theta.vercel.app/stats |

## Testnet contracts

| Contract | ID |
|---|---|
| `lifeboat-factory` | [`CBIH7Z5BU5JCRHKGNGPNB2VO467AXGC4QEW32SOFHB35VCJE46NQWZRU`](https://stellar.expert/explorer/testnet/contract/CBIH7Z5BU5JCRHKGNGPNB2VO467AXGC4QEW32SOFHB35VCJE46NQWZRU) |
| `price-guard` (Reflector + RedStone median) | [`CA7PYEED35GT37U377O4JL4CV7G3UER5FV3T6UOXMGWY5MH3TVODWYE3`](https://stellar.expert/explorer/testnet/contract/CA7PYEED35GT37U377O4JL4CV7G3UER5FV3T6UOXMGWY5MH3TVODWYE3) |
| `lifeboat-vault` (demo) | [`CDKHTSYVDRAC5LOKOJCUUUB37VVKNZ2YDXLAJBYTKE2EQXGUTE4DUJS5`](https://stellar.expert/explorer/testnet/contract/CDKHTSYVDRAC5LOKOJCUUUB37VVKNZ2YDXLAJBYTKE2EQXGUTE4DUJS5) |
| `lifeboat-account` (Mum, from the deploy script) | [`CA5EU53L7ERJUXA6RPSL2MFVOPNCKAPOUZ4VKVJC4WQU4ZIPOKC3YN5M`](https://stellar.expert/explorer/testnet/contract/CA5EU53L7ERJUXA6RPSL2MFVOPNCKAPOUZ4VKVJC4WQU4ZIPOKC3YN5M) |
| decoy account (same Wasm, decoy config) | [`CDQ5GNQUMQMBDFKQJ7WEGIHLOHPTZFW5SBERLC3GZNOLWS4WEMFRB244`](https://stellar.expert/explorer/testnet/contract/CDQ5GNQUMQMBDFKQJ7WEGIHLOHPTZFW5SBERLC3GZNOLWS4WEMFRB244) |

Wasm hashes and deploy transactions: [`deployments/testnet.json`](deployments/testnet.json). Every scene of the last demo run with its tx hash: [`deployments/testnet-demo.json`](deployments/testnet-demo.json).

## Architecture

```
 Owner phone (PWA)                       Guardian (PWA / CLI, air-gapped QR)
  passkey (P-256, WebAuthn)               ML-DSA-65 key
  freeze-only key (ed25519)                    │ veto · freeze · rescue · approve
  duress PIN → decoy account                   │
        │ signs auth entries only               │
        ▼                                       ▼
 ┌──────────── api (Railway, one Bun server) ─────────────┐
 │ relayer: pays fees, allowlists Lifeboat calls, no keys │
 │ indexer: getEvents → SQLite (/status /pending /history)│
 │ alerts: Telegram /watch, in-app feed                   │
 │ keeper: TTL extension, opt-in execute()                │
 │ copilot: rules engine (+ Claude for wording, optional) │
 └────────────────────────┬───────────────────────────────┘
                          ▼  Stellar testnet (Protocol 30)
  lifeboat-factory ──deploys──▶ lifeboat-account ──rescue only──▶ lifeboat-vault
   (no authority after)          __check_auth: default deny        2 keys to spend
                                  queue / veto / freeze / admin     heir switch
                                        │
                                   price-guard ── Reflector, RedStone (median)
```

- **`__check_auth` is default-deny.** Token transfers must fit the rolling USD cap; `approve` counts the full allowance; any other call must be on a delayed allowlist; contract deploys are rejected.
- **Owner signatures** use OpenZeppelin's WebAuthn verifier unchanged (passkeys from Safari, Chrome, Android).
- **Guardian signatures** are ML-DSA-65 over `SHA-256("LIFEBOAT-v1" ‖ network ‖ contract ‖ action ‖ params ‖ nonce ‖ expiry)`: per-guardian nonces, expiry ledger, domain separation. Key binding and `sig_data` encoding follow the Starseal / Perch / nido format.
- **Factory front-running defence:** salt = hash(owner key ‖ full config), and deploy requires the owner's passkey signature over that config. The app re-reads the deployed config before funding.
- **The relayer is the transaction source and pays fees**; users sign only their own auth entries. Worst case for a compromised relayer is refusing service.

More: [`docs/VERIFY.md`](docs/VERIFY.md) (day-1 checks), [`docs/VERSIONS.md`](docs/VERSIONS.md) (pinned toolchain and deviations).

## Threat model (summary)

| Attack | What stops it | Proven by |
|---|---|---|
| Stolen, unlocked phone | instant cap; big transfers wait; guardian veto/freeze | `demo:e2e` scenes 4–6, `test.rs` |
| Forced transfer ("one chance") | decoy wallet + silent freeze + rescue | `demo:e2e`, `web:e2e` step 7–8 |
| Many small payments | two rolling 24h USD buckets | proptest `rolling_ring_never_exceeds_cap` |
| Unpriced / junk token | refused price = +∞ USD → waits | `price-guard` tests |
| Stale or divergent oracle | median, freshness and spread checks; refuse = wait | `price-guard` tests |
| Unlimited `approve` | full allowance counts; huge allowances rejected | `test.rs`, fuzz `check_auth_contexts` |
| Rogue guardian steals | rescue only to the committed vault; no spend path | proptest `money_only_leaves_to_owner_chosen_destinations` |
| Rogue guardian locks the account | 7-day removal the guardian can't veto | `test.rs` |
| Replayed guardian signature | nonce + expiry ledger + domain separation | `test.rs`, `UnknownGuardian` scene |
| Thief loosens rules / adds himself as contact | loosening waits 48h (contacts 24h) and is vetoable | proptest `admin_changes_never_apply_early_or_after_veto`, demo scenes |
| Pressured early approval | blocked 24h after any freeze/unfreeze; 2 guardians above $1,000; pressure warning in the app | `EarlyApprovalBlocked` scene, `test.rs` |
| Factory backdoor / front-running | factory keeps no authority; config-bound salt + owner signature | `lifeboat-factory` tests |
| Compromised relayer or Copilot | relayer holds no user keys; Copilot holds none | `services:e2e` check 11 |

## Tests and costs

| Layer | Result |
|---|---|
| Rust unit + property tests (account 59, price-guard 14, vault 11, common 9, factory 4, shared vectors 1) | **98 passed** |
| Fuzz targets (`cargo fuzz`) | `check_auth_contexts`, `check_auth_signature` |
| TS: SDK payload builder vs contract (shared vectors), Copilot eval | **28 passed** |
| Testnet replay (`demo:e2e`) | **22/22 scenes** in 119 s |
| Backend e2e against Railway (`services:e2e`) | **12/12** |
| Browser e2e against Vercel + Railway, real WebAuthn passkey (`web:e2e`) | **8/8** |
| ML-DSA-65 guardian veto, measured on testnet | **4,396,319** CPU instructions |

**Copilot eval:** 13 hand-written synthetic cases (robbery, phone theft, rent, salary split, a normal large payment, …). The rules engine gets precision 100% and recall 100% on "should the guardian veto?". These cases are synthetic and small, written by us. Treat the number as a regression check, not as evidence of real-world accuracy.

## What's not done, or mocked (honest)

- **Not built yet:** Circle CCTP inflow, SEP-24 naira on/off-ramp, exchange (muxed) deposit flow, shared scam radar, WhatsApp and Web Push alerts, MCP server, Stellar Registry badge, Kani proofs, the "Protected mode" sample-wallet integration.
- **In the contract, not in the app UI:** scheduled payments, inheritance switch (account and vault), guardian removal and owner recovery. They're tested in Rust, not clickable yet.
- **Practice mode keeps every role on one device.** The demo device holds the guardian's ML-DSA key and the freeze-only key, so one person can play both sides. A separate guardian invite flow, with the key encrypted by passkey PRF, isn't built; the CLI is the real separate-device guardian today.
- **Languages:** the Copilot explains in 5 languages; the rest of the app is English only. Non-English strings were written by us and have **not** been checked by native speakers yet.
- **Decoy history** is whatever the decoy really did. The keeper doesn't yet generate background activity for it.
- **Prices:** testnet XLM ≈ $0.118, so the $10 practice cap is ~85 XLM. NGN is shown at a fixed 1,550 per USD.
- **No real-user quotes yet.** We'll add them only once real people have tried it.

**Honest limits of the design:** network transaction signatures are still Ed25519, so this doesn't make Stellar itself post-quantum. Queued transfers are visible on-chain. Urgent big payments need a contact or guardian approval. Duress mode protects money, not people: hand over the decoy; don't resist.

## Reused libraries and credits

- **OpenZeppelin stellar-contracts** (MIT): WebAuthn verifier and wire format, pinned at commit `a3725b8`.
- **Starseal, Perch, nido:** the ML-DSA key/signature format we align with.
- **Reflector** and **RedStone**: testnet price feeds.
- `soroban-sdk` 30, `@stellar/stellar-sdk`, `@noble/post-quantum`, `@noble/curves`, `@noble/hashes`, `fips204`, `p256`, `ed25519-dalek`, `proptest`, `cargo-fuzz`.
- Web: React, Vite, Tailwind CSS, shadcn/ui (Base UI), framer-motion, lucide, sonner, qrcode.react. API: Bun, SQLite, `@anthropic-ai/sdk`.

Built for Stellar Hacks: Full Orbit, December 2026.
