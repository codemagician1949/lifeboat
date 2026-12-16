# Lifeboat

**Crypto has no undo button. Lifeboat adds one.**

A Stellar smart wallet for families:
- **Big transfers wait**, and someone you trust can stop them.
- **A duress PIN** opens a real decoy wallet and silently freezes the real one.
- **Rescue goes only to your own vault.** A guardian can never choose where your money goes.

<p align="center">
  <img src="docs/screenshots/home.png" width="190" alt="Wallet home" />
  <img src="docs/screenshots/send-waits.png" width="190" alt="Send: waits 24h" />
  <img src="docs/screenshots/guardian-copilot.png" width="190" alt="Guardian with Copilot" />
  <img src="docs/screenshots/decoy-home.png" width="190" alt="Decoy wallet" />
</p>

> ### Check it in 2 minutes
> - **Live app (testnet):** https://lifeboat-theta.vercel.app → *Try the 2-minute practice*.
>   - It creates a real Lifeboat on testnet with a passkey, funded with practice XLM.
>   - No wallet or XLM needed.
> - **Run it yourself:** `bun install && bun run demo`. This starts the local app and API against the deployed testnet contracts.
> - **Replay every scene on testnet:** `bun run demo:e2e`. It runs 22 scenes in about 2 minutes and writes the tx hashes to [`deployments/testnet-demo.json`](deployments/testnet-demo.json).
> - **Key transactions** (stellar.expert, testnet, from the last `demo:e2e` run):
>   - [guardian ML-DSA-65 veto](https://stellar.expert/explorer/testnet/tx/880c1cb0edb9564f01dfdfbf24c197c95030c709efa91468be8e05c99b2134bf)
>   - [decoy pays the robber](https://stellar.expert/explorer/testnet/tx/a280ae66f009ada0f9c11d79743d8300a01bdf215462ceea4f7d8ed1240b718a)
>   - [silent freeze](https://stellar.expert/explorer/testnet/tx/b7cbccc99ec7f31ca8dd8875912e30aebc6f3492ae6ab7ed89c346779091e67a)
>   - [rescue to the vault](https://stellar.expert/explorer/testnet/tx/f3e03a40bf5812774b22d1f61572da84fad6a9ce5b48571effbecbacee702198)
>   - [early release of urgent rent](https://stellar.expert/explorer/testnet/tx/43df23ee1e0a7864a2d9136fcea3967ef30abe30dca1cdf491df1a0b061242d6)
> - **Factory:** [`CD5YHQOE…KD7Q`](https://stellar.expert/explorer/testnet/contract/CD5YHQOEZHUYJJLAZAFAKDKNRUMW3POJEKBTGTLDKLMMH2COH4I2KD7Q). It was deployed from the attested [v0.1.0 release](https://github.com/codemagician1949/lifeboat/releases/tag/v0.1.0); the full table is below.

---

## What's new

Spending limits, timelocks and guardians are old ideas: Argent shipped them on Ethereum in 2019. Lifeboat builds on them and adds three things.

1. **A duress PIN with a believable decoy.**
   - Under threat, the PIN opens a *real*, funded second account. It looks identical and really pays.
   - At the same moment, the phone signs `freeze()` with a freeze-only key.
   - The robber sees a normal wallet, and the real money can't move.
   - The contract never knows about "duress". It's purely a choice of which account the app opens.
2. **Rescue that can only go to your own vault.**
   - A guardian can veto, freeze, rescue or release, but **never choose a destination or an amount**.
   - Rescue pays only the vault committed at setup.
   - The vault itself needs two keys: an offline recovery key plus the owner's passkey.
3. **A veto you can understand.**
   - When a transfer is queued, the guardian sees the **Guardian Copilot**: a 0–100 risk score, the reasons, and a recommended action.
   - It explains in English, Nigerian Pidgin, Yorùbá, Hausa or Igbo.
   - It advises only.

The keys that can rescue or change the rules are **ML-DSA-65** (Protocol 30, CAP-87). Rescue is the most powerful path, so it uses the signature that's hardest to forge.

## The problem

In Lagos, "one chance" is a bus that isn't a bus. Once you're inside, they take your phone, unlock it, and make you send everything. Crypto makes it worse: a transfer is final in five seconds.

Remittance families are the most exposed:
- A son in London sends dollars home, and his mother receives USDC on a phone.
- That phone can be snatched, SIM-swapped, or used under force.
- Scam calls ("send it now, it's urgent") work the same way.

Lifeboat gives that money three things: a pause, a person who can say "stop", and a place it can always be rescued to.

## What Lifeboat guarantees

**A guardian can never choose where your money goes, and big money never moves fast without a human check.**

Money can leave a Lifeboat only in these five ways. No other way exists, and a property test enforces it (`money_only_leaves_to_owner_chosen_destinations`).

| # | Exit | Who chose the destination |
|---|---|---|
| 1 | **Instant**: within the rolling 24h USD cap (with a separate cap for contacts active ≥ 24h) | The owner, signed |
| 2 | **Queued**: waits 24h, 48h or 72h by size and can be vetoed; guardians can release it early | The owner, signed |
| 3 | **Scheduled**: a recurring payment set up through the 48h vetoable admin path | The owner, committed in advance |
| 4 | **Rescue**: started by a guardian | The vault committed at setup (changing it takes 48h and can be vetoed) |
| 5 | **Inheritance**: after 180 days of inactivity plus a 30-day wait the owner can veto | The heir, committed through the 48h path |

**Tighten instantly, loosen slowly:**
- Lowering limits, removing a contact or freezing applies at once.
- Anything that loosens protection waits 48h, and any guardian can veto it.

## What you can do in the app

| | Owner | Guardian |
|---|---|---|
| Everyday | Instant small sends; big sends wait with a countdown and can be cancelled; receive (C-address, exchange `W…` deposit address, QR); deposit from Base over CCTP; naira-style cash-out and top-up through a SEP-24 anchor | Inbox with Copilot explanation → **Veto / Freeze / Rescue / Release early** |
| Rules | Contacts (24h activation), limits, scheduled payments, heir, new guardians: each change waits 48h and is shown under "Changes waiting" with Cancel | Vetoes any rule change; can never apply one for the owner |
| Emergencies | Duress PIN → decoy + silent freeze; "I've been robbed" freeze; **lost phone → recover** (new passkey, guardian signs, 7-day wait the old phone can cancel), then set up a new decoy and duress PIN | Signs a recovery from a code or QR; air-gapped signing with the CLI over multi-part QR |
| Accessibility | Parent mode (big text, Send / Receive / Help), 5 languages, practice drills | Joins from their own device (`/join`); key encrypted with passkey PRF or a passphrase, plus a backup file |

Public testnet stats are at [`/stats`](https://lifeboat-theta.vercel.app/stats).

## How to run

You need [Bun](https://bun.sh) ≥ 1.4. The contracts also need Rust 1.91+ (target `wasm32v1-none`) and `stellar-cli` 30.

```bash
bun install
bun run demo          # API + web app on http://localhost:5173, using the deployed testnet contracts
bun run verify        # every test, then replays the testnet flows; ends with PASS/FAIL
```

**No keys are required:**
- The API creates a throwaway testnet relayer key and funds it from friendbot.
- The Copilot falls back to its rule-based explainer when `ANTHROPIC_API_KEY` is unset.

Every command and its expected output is in [`AGENTS.md`](AGENTS.md). The main ones:

| Command | What it proves | Last result |
|---|---|---|
| `cargo test --workspace` | contracts, property tests, shared vectors | **126 passed** |
| `bun test` | SDK payload vs contract (shared vectors), QR, recovery codes, CCTP, relayer rules, alerts, MCP, Copilot eval | **68 passed** |
| `bun run demo:e2e` | the whole demo story on testnet | **22/22 scenes** in 100 s |
| `bun run recovery:e2e` | lost phone: guardian-signed recovery, online and air-gapped | **6/6** |
| `bun run anchor:e2e` | SEP-45 sign-in with the passkey, SEP-24 cash-out (small instant, big waits) and top-up | **6/6** |
| `bun run airgap:e2e` | guardian veto signed offline, carried by multi-part QR | PASS |
| `bun run deposit:e2e` | exchange deposit to a muxed `W…` address credits the Lifeboat | PASS |
| `bun run example:protected` | "Protected mode" added to an ordinary wallet | PASS |
| `API_URL=… bun run services:e2e` | relayer, indexer, alerts, keeper, Copilot, scam radar, push | **20/20** against the live API |
| `API_URL=… bun run mcp:e2e` | MCP server: read tools; writes can only queue or propose | **8/8** against the live API |
| `bun run web:e2e` | real Chrome with a virtual WebAuthn passkey, from onboarding to duress | **19/19** against the live Vercel + Railway deployment |
| `cargo kani -p policy-proofs` | formal proofs of the policy math | 8 of 9 verified; rolling cap not finished |

**Environment variables** (all optional; see `.env.example`):
- API: `RELAYER_SECRET` (testnet fee-payer), `ANTHROPIC_API_KEY` (Copilot wording via Claude), `COPILOT_MODEL` (default `claude-sonnet-5-5`), `TELEGRAM_BOT_TOKEN`, `TELEGRAM_BOT_NAME`, `WHATSAPP_TOKEN`, `WHATSAPP_PHONE_ID`, `WHATSAPP_APP_SECRET`, `WHATSAPP_VERIFY_TOKEN`, `VAPID_*`, `COPILOT_AUTOFREEZE_AT`, `APP_URL`, `CORS_ORIGIN`, `INDEXER_DB`, `PORT`.
- Web: `VITE_API_URL`, `VITE_NGN_PER_USD`.

## Live deployment

| | URL |
|---|---|
| Web app (Vercel) | https://lifeboat-theta.vercel.app |
| API (Railway: relayer, indexer, alerts, keeper, Copilot, MCP) | https://api-production-49a0475c.up.railway.app/health |
| Public stats (testnet) | https://lifeboat-theta.vercel.app/stats |

## Testnet contracts

All six contracts were deployed from the release files of [v0.1.0](https://github.com/codemagician1949/lifeboat/releases/tag/v0.1.0). The on-chain Wasm hash equals that release's `SHA256SUMS`.

| Contract | ID |
|---|---|
| `lifeboat-factory` | [`CD5YHQOEZHUYJJLAZAFAKDKNRUMW3POJEKBTGTLDKLMMH2COH4I2KD7Q`](https://stellar.expert/explorer/testnet/contract/CD5YHQOEZHUYJJLAZAFAKDKNRUMW3POJEKBTGTLDKLMMH2COH4I2KD7Q) |
| `price-guard` (Reflector + RedStone median) | [`CCG6EUIQB6C5V3RSHNPVQRT4OMWT27WGKW7N2ZP7ZNZ2OUIEPDHDIDC5`](https://stellar.expert/explorer/testnet/contract/CCG6EUIQB6C5V3RSHNPVQRT4OMWT27WGKW7N2ZP7ZNZ2OUIEPDHDIDC5) |
| `scam-radar` (advisory) | [`CBHFW7CVPFY3OJUZG2CJTMH5SHTW3O7US4G54J5JEZKHCLSMNGDG2J4S`](https://stellar.expert/explorer/testnet/contract/CBHFW7CVPFY3OJUZG2CJTMH5SHTW3O7US4G54J5JEZKHCLSMNGDG2J4S) |
| `lifeboat-vault` (demo) | [`CB2VFJLTXFNUAP7ORGIQQXXJD5KZKJUNZUOQ437XYD4BF2R2U54LAKQM`](https://stellar.expert/explorer/testnet/contract/CB2VFJLTXFNUAP7ORGIQQXXJD5KZKJUNZUOQ437XYD4BF2R2U54LAKQM) |
| `lifeboat-account` (from the deploy script) | [`CBUOWJQWGKAS53X6U277PXKZURDYYK6T7ILRAUP7OLPQRJYX2VGCAW2Q`](https://stellar.expert/explorer/testnet/contract/CBUOWJQWGKAS53X6U277PXKZURDYYK6T7ILRAUP7OLPQRJYX2VGCAW2Q) |
| decoy account (same Wasm, decoy config) | [`CB4ACTY5ZCOEQUMNE6JWJYRJCJMTZVAVOI2C3OGERO36TEUWMNGHMYUX`](https://stellar.expert/explorer/testnet/contract/CB4ACTY5ZCOEQUMNE6JWJYRJCJMTZVAVOI2C3OGERO36TEUWMNGHMYUX) |

More records:
- Wasm hashes, deploy transactions and the Stellar Registry entries are in [`deployments/testnet.json`](deployments/testnet.json).
- Every scene of the last demo run, with its tx hash, is in [`deployments/testnet-demo.json`](deployments/testnet-demo.json).

**Check the build yourself:**
```bash
gh release download v0.1.0 -R codemagician1949/lifeboat
gh attestation verify lifeboat-account_v0.1.0.wasm -R codemagician1949/lifeboat
stellar contract fetch --id CBUOWJQWGKAS53X6U277PXKZURDYYK6T7ILRAUP7OLPQRJYX2VGCAW2Q --network testnet | shasum -a 256   # 8ad7aa8e… = the line in SHA256SUMS
```

## Architecture

```mermaid
flowchart LR
  subgraph Phone["Owner phone (PWA)"]
    PK[passkey P-256] --- FZ[freeze-only key]
    PIN[duress PIN → decoy]
  end
  G["Guardian (PWA / CLI, air-gapped QR)<br/>ML-DSA-65 key"]
  subgraph API["API on Railway (one Bun server, holds no user keys)"]
    R[relayer: pays fees] --- I[indexer → SQLite]
    A[alerts: Telegram · WhatsApp · Web Push] --- K[keeper: TTL, opt-in execute]
    C[Copilot: rules + optional Claude] --- M[MCP: read, queue, propose]
  end
  subgraph Chain["Stellar testnet, Protocol 30"]
    F[lifeboat-factory<br/>no authority after deploy] -->|deploys| L[lifeboat-account<br/>__check_auth default deny]
    L -->|rescue only| V[lifeboat-vault<br/>2 keys to spend]
    L --> P[price-guard<br/>Reflector + RedStone median]
    L -. advisory .- S[scam-radar]
  end
  Phone -->|signed auth entries| R
  G -->|veto · freeze · rescue · release| R
  R --> Chain
  I --> Chain
```

- **`__check_auth` is default-deny:**
  - Token transfers must fit the rolling USD cap.
  - `approve` counts the full allowance against the cap.
  - Any other call must be on a delayed allowlist.
  - Contract deploys are rejected.
- **Owner signatures** use OpenZeppelin's WebAuthn verifier unchanged, so passkeys work from Safari, Chrome and Android.
- **Guardian signatures** are ML-DSA-65 over `SHA-256("LIFEBOAT-v1" ‖ network ‖ contract ‖ action ‖ params ‖ nonce ‖ expiry)`.
  - Each guardian has its own nonce, and every signature carries an expiry ledger and domain separation.
  - Key binding and the `sig_data` encoding follow the Starseal / Perch / nido format.
- **Factory front-running defence:**
  - salt = hash(owner key ‖ full config), and deploy requires the owner's passkey signature over that config.
  - The app re-reads the deployed config before funding it.
- **The relayer is the transaction source and pays fees.** Users sign only their own auth entries, so the worst a compromised relayer can do is refuse service.

More in [`docs/ARCHITECTURE.md`](docs/ARCHITECTURE.md): flows, storage and archival restore, verified builds. See also [`docs/VERIFY.md`](docs/VERIFY.md) (day-1 checks) and [`docs/VERSIONS.md`](docs/VERSIONS.md) (pinned toolchain and deviations).

## Threat model (summary)

The full table has **41 attacks**, each with the test that proves the defence: [`docs/THREAT-MODEL.md`](docs/THREAT-MODEL.md).

| Attack | What stops it | Proven by |
|---|---|---|
| Stolen, unlocked phone | instant cap; big transfers wait; guardian veto or freeze | `demo:e2e`, `test.rs` |
| Forced transfer ("one chance") | decoy wallet + silent freeze + rescue to the vault | `demo:e2e`, `web:e2e` 16–17 |
| Many small payments | two rolling 24h USD buckets | proptest `rolling_ring_never_exceeds_cap`, `many_small_payments_hit_the_rolling_cap` |
| Junk token / stale or divergent oracle | an unpriced token counts as +∞ USD; median, freshness and spread checks; a refused price means wait | `price-guard` tests, Kani `delay_tiers_are_monotone_and_bounded` |
| Unlimited `approve`, malicious call | the full allowance counts; default deny; delayed allowlist | `test.rs`, fuzz `check_auth_contexts` |
| Rogue guardian steals | rescue goes only to the committed vault; there is no spend path | proptest `money_only_leaves_to_owner_chosen_destinations` |
| Rogue guardian "recovers" the account | 7-day wait; the owner cancels from any device; red banner in the app | `recovery_by_guardian_waits_7_days_owner_can_cancel`, `recovery:e2e`, `web:e2e` 15 |
| Thief loosens rules or adds himself as a contact | loosening waits 48h (contacts 24h) and can be vetoed | proptest `admin_changes_never_apply_early_or_after_veto`, Kani `a_tightening_never_loosens_anything` |
| Pressured early approval | blocked for 24h after any freeze or unfreeze; 2 guardians above $1,000; pressure warning | `EarlyApprovalBlocked` scene, `test.rs` |
| Factory backdoor or front-running | the factory keeps no authority; config-bound salt plus the owner's signature | `lifeboat-factory` tests |
| Archived state forgets a freeze | entries are restored intact, never recreated | `archived_state_is_restored_intact_never_reset` |
| Deployed code ≠ published source | the build runs twice and must match byte for byte; attested; on-chain hash = `SHA256SUMS` | `release-contracts.yml`, `gh attestation verify` |

## Tests and costs

| Layer | Result |
|---|---|
| Rust unit + property tests (account 64, scam-radar 13, price-guard 14, vault 11, common 9, factory 5, vectors 1, plus the 9 policy tests run again by `policy-proofs`) | **126 passed** |
| Property tests (proptest) | 3 invariants: owner-chosen exits only, per-bucket caps, admin delays and vetoes |
| Fuzz targets (`cargo fuzz`) | `check_auth_contexts`, `check_auth_signature` |
| Kani proofs (`contracts/policy-proofs`, on the same `policy.rs` the contract compiles) | 8 of 9 harnesses verified: negative amounts, window total, tiers, early-release guardian count, tightening, delays, overflow. The rolling-cap harness **hasn't finished yet** (the rolling cap is covered by unit tests and a proptest instead). [Details](docs/THREAT-MODEL.md#formal-checks-kani) |
| TypeScript (`bun test`) | **68 passed** in 9 files |
| Testnet e2e | demo 22/22 · recovery 6/6 · anchor 6/6 · services 20/20 · MCP 8/8 · browser 19/19 (live) · air-gap, deposit and protected-mode PASS |
| Guardian ML-DSA-65 veto, measured on testnet | **4,429,254** CPU instructions (the network limit is 100,000,000) |
| Instant $5 XLM transfer: `__check_auth` with a WebAuthn (passkey-format) signature plus the oracle median | 7,937,372 CPU instructions |

**Copilot eval:** 13 hand-written synthetic cases: robbery, phone theft, rent, a salary split, a normal large payment, and others.
- The rules engine gets 100% precision and 100% recall on "should the guardian veto?".
- The cases are synthetic, small and written by us. Treat the number as a regression check, not as evidence of real-world accuracy.

## What's not done, partial or mocked (honest)

Full detail is in [`docs/STATUS.md`](docs/STATUS.md).

**Partial:**
- **CCTP "deposit from any chain":** the SDK, the relayer rule and the UI are built and unit-tested. The testnet run (`cctp:e2e`) **skips**: it needs a Base Sepolia key funded with ETH and test USDC, which we don't have yet.
- **The naira ramp uses the SDF SEP-24 test anchor**, not a Nigerian anchor. Cash-out works, and big cash-outs wait.
  - The test anchor marks a withdrawal as an error when the payment arrives inside a contract call (`execute` or `guardian_approve`), even though the money arrives.
  - That bookkeeping problem is on the anchor's side.
- **Alerts:** the Telegram and WhatsApp code is unit-tested, but no bot token is configured on the live API. Web Push is live.
- **Languages:** non-English strings are machine-assisted and **not yet reviewed by native speakers**. The app says so in Settings.
- **The PRF path for encrypting the guardian key** isn't covered by automated tests, because Chrome's virtual authenticator has no PRF. The passphrase path is tested.
- **A recovered phone re-arms duress in 48h:** it can make a new decoy and duress PIN at once, but its new freeze-only key waits the 48h vetoable path. Until then the duress PIN opens the decoy without freezing the real wallet, and the app says so.
- **Stellar Registry:** published under `unverified/`. The verified namespace needs the registry manager's signature.
- **stellar.expert:** the release workflow submits every hash to stellar.expert's validation API, which answered `{"ok":1}`. We haven't seen a "verified" badge on the testnet pages, so we don't claim one.
- **Practice mode keeps every role on one device,** so one person can play both sides. The separate-device guardian flow (`/join`) is real and tested.

**Mocked:**
- NGN is shown at a fixed 1,550 per USD.
- Practice money is testnet XLM.
- The test recipients (Bob, Landlord, the robber) are fixed testnet addresses.

**Not done:**
- **Mainnet:** not deployed. It needs the owner's explicit approval.
- **Real-user quotes:** none yet. We'll add them only once real people have tried it.

**Honest limits of the design:**
- Network transaction signatures are still Ed25519, so this doesn't make Stellar itself post-quantum.
- Queued transfers are visible on-chain.
- Urgent big payments need a contact or a guardian's approval.
- Duress mode protects money, not people. Hand over the decoy; don't resist.

## Reused libraries and credits

- **OpenZeppelin stellar-contracts** (MIT): WebAuthn verifier and wire format, pinned at commit `a3725b8`.
- **Starseal, Perch, nido:** the ML-DSA key and signature format we align with.
- **Reflector** and **RedStone:** testnet price feeds.
- **SDF test anchor** (`testanchor.stellar.org`): SEP-45 / SEP-24. **Circle CCTP v2:** cross-chain USDC.
- **Contracts and tooling:** `soroban-sdk` 30, `stellar-cli` 30, `fips204`, `p256`, `ed25519-dalek`, `proptest`, `cargo-fuzz`, Kani, `stellar-registry-cli`.
- **TypeScript:** `@stellar/stellar-sdk`, `@noble/post-quantum`, `@noble/curves`, `@noble/hashes`, `@modelcontextprotocol/sdk`, `@anthropic-ai/sdk`, `web-push`, `viem`.
- **Web:** React, Vite, Tailwind CSS, shadcn/ui (Base UI), framer-motion, lucide, sonner, qrcode.react. **API:** Bun, SQLite.

Built for Stellar Hacks: Full Orbit, December 2026.
