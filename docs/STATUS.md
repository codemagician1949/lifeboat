# STATUS (2026-12-29)

Everything below is on **Stellar testnet**. Nothing has been deployed to mainnet (E4 needs the user's explicit approval).

## Works, with proof

| Area | Proof |
|---|---|
| **Contracts:** account, vault, factory, price-guard, scam-radar | 160 Rust tests (account 77, scam-radar 24, price-guard 14, vault 21, common 9, factory 5, shared vectors 1, plus the 9 policy unit tests run again by `policy-proofs`). Includes 3 proptest invariants (10,000 random cases each passed on Dec 26; CI runs 500 each per push) and 2 cargo-fuzz targets |
| **Verified build** | Release [v0.3.0](https://github.com/codemagician1949/lifeboat/releases/tag/v0.3.0) (Dec 26; earlier: v0.1.0, v0.2.0). [v0.3.1](https://github.com/codemagician1949/lifeboat/releases/tag/v0.3.1) (Dec 28) changes only the vault: kit + guardian pays only the linked Lifeboat. [v0.3.2](https://github.com/codemagician1949/lifeboat/releases/tag/v0.3.2) (Dec 29) fixes the outside review's findings (LB-01 to LB-07); the testnet contracts were redeployed from it (Sigstore attestation verified). Built twice in CI, byte-identical; Sigstore attestation per Wasm; `source_repo`/`source_rev`/`source_sha256` in the Wasm metadata. **All six testnet contracts were deployed from these files**: on-chain Wasm hash = `SHA256SUMS` (checked with `stellar contract fetch`) |
| **Stellar Registry** (testnet) | 5 Wasm published as `unverified/lifeboat-*@0.3.2` (0.1.0 and 0.3.0 also listed; the account Wasm by hash, as it is too large to publish inline); the factory, price-guard and scam-radar names point at the v0.3.2 contracts. Tx links in `deployments/testnet.json → registry` |
| **Guardian ML-DSA-65:** veto, freeze, rescue, early release | `demo:e2e`: 29/29 scenes on the release-built contracts (Dec 29, v0.3.2), including the thief's allowance revoked by the freeze and a vault swap proposed before the freeze voided after the unfreeze, and the vault link: the vault refuses an account that doesn't name it, and after linking, Mum's later account actions moved the vault's clock. Veto = 4,473,868 CPU instructions. Hashes in `deployments/testnet-demo.json` |
| **Duress:** decoy + silent freeze | `demo:e2e`; `web:e2e` (duress steps) in a real browser; re-arming on a recovered phone: step 18 |
| **Passkey owner signing** in the browser | `web:e2e` with Chrome's virtual WebAuthn authenticator: real P-256 signatures accepted on-chain |
| **Owner recovery** after a lost phone | Web flow (new passkey → code/QR → guardian signs → 7-day countdown → finish). CLI `recover` online and air-gapped. `recovery:e2e` 6/6; `web:e2e` (recovery steps); Rust `recovery_by_guardian_waits_7_days_owner_can_cancel` |
| **Owner sees and cancels pending rule changes** | "Changes waiting" in Rules, with a red banner for a guardian-started recovery (`web:e2e` ("old phone cancels recovery" step)) |
| **Exchange deposits** (CAP-84 `W…` muxed addresses) | `deposit:e2e` (SAC credits the C-address; `to_muxed_id` shown as "deposit tag") |
| **Move an existing wallet in** (Freighter, or a secret key / SEP-5 phrase signed in the page; one SAC transfer per asset; old account keeps its reserve) | `migrate:e2e` PASS ([tx](https://stellar.expert/explorer/testnet/tx/c74a6b6d6893930de410193c0863b410269d527f3e550ff62830d8f967e593bf)); `web:e2e` with a 12-word phrase, plus "kept nothing" (every request and all browser storage searched for the phrase and key) and the browser lock (Content-Security-Policy: an unlisted server is refused; every request stayed on the list; also on /proof). Freighter path not yet clicked through with the real extension |
| **Naira ramp via SEP-24** (SDF test anchor stands in for a naira anchor) | `anchor:e2e` 6/6: SEP-45 sign-in with the passkey; small cash-out instant; big cash-out queues and keeps the memo id; top-up |
| **Protected mode for any wallet** | `examples/protected-wallet` (~10-line diff); `example:protected` on testnet |
| **Air-gapped guardian** | `airgap:e2e`: request (1 QR) → sign offline → 10 QR parts → submit in any order |
| **Anonymous scam reports** (Semaphore v4, Groth16 on BN254, group on-chain) | Scam radar redeployed from release [v0.3.2](https://github.com/codemagician1949/lifeboat/releases/tag/v0.3.2) on Dec 29 (radar code unchanged since v0.2.0). `zk:live` 4/4: a real proof verified by the testnet radar in 32,681,227 CPU instructions ([tx](https://stellar.expert/explorer/testnet/tx/89e102006aacca55979fcc85ff39abfd2e573e8830e64cca0267bd12092e2969)), refused for another address. **End to end live (Dec 24):** `zk:report -- --send` 8/8, guardian [join](https://stellar.expert/explorer/testnet/tx/8202f1afc701c272b727d59b96c1369324ecd9359e2a0abf483f0cf8dd2b490f) then [anonymous report](https://stellar.expert/explorer/testnet/tx/ba85e5fa58a392c3c4309d46b6e15644b3cd02cc86a8b9a1ecb16e4e7b9f2a3e) (32,982,855 CPU instructions), count 0 → 1, a repeat by the same member refused (receipt `deployments/testnet-zk-report.json`). That run used the previous radar (`CDOO3LIR…TOX5`, scam-radar code unchanged since); the Dec 29 v0.3.2 radar's group starts empty, and joining it needs a Lifeboat from the current factory at least 7 days old, so the earliest live join there is Jan 5, 2027. `zk:browser`: Chrome makes a proof in ~4 s and the testnet radar accepts it. /proof re-checks it live. 11 Rust tests with real proofs (join eligibility, nullifiers, wrong target, tampered points, non-canonical inputs, on-chain Poseidon root = Semaphore's own tree) |
| **Backend** (relayer, indexer, alerts, keeper, Copilot, scam radar, push, decoy activity) | `services:e2e` 22/22 against the live Railway API (Dec 29; includes one-time chat link codes and signed keeper consent) |
| **MCP server** (read + request-only writes) | `mcp:e2e` 8/8 against the live API; 7 tools |
| **Copilot** (rules; Claude wording optional) | `bun test` eval: 13 synthetic cases, precision/recall 100% |
| **5 languages** (English, Pidgin, Yorùbá, Hausa, Igbo) in the app and Copilot | Machine-assisted, then reviewed by native speakers (Dec 25). Scope: home, send, PIN and Parent-mode screens (42 strings) and Copilot explanations; other screens are English. Two home lines added Dec 30 (practice / no independent guardian) are English in every language until reviewed. `web:e2e` runs Parent mode in Yorùbá |
| **Kani proofs of the policy math** | All 35 harnesses verified (`cargo kani -p policy-proofs -j 4 --output-format terse`, ~10 min; CI runs all of them), including the rolling cap as 25 per-slot harnesses plus one for the first day, and one proving a spend is counted for a full 24 hours. Limits: each rolling-cap harness fixes the time (the ring, amount and cap are symbolic); values are bounded (amounts ≤ 255 units, caps ≤ 65,535). Full i128 values are covered by the proptest `rolling_ring_never_exceeds_cap`. See the table in `docs/THREAT-MODEL.md` |
| **Archival** | `archived_state_is_restored_intact_never_reset`; restore steps in `docs/ARCHITECTURE.md` |
| **TS** | `bun test`: 117 tests in 17 files (SDK vectors vs contract, QR parts, recovery codes, CCTP encoding, policy predictor, relayer rules, alerts incl. WhatsApp, MCP, Copilot eval, FX median, FX sources, account migration, proof judge) |
| **Proof** | `bun run proof` and https://lifeboat-theta.vercel.app/proof: **24/24** claims in the terminal, 25/25 in the browser (adds the browser lock), checked against testnet RPC, Horizon and GitHub only (release hashes, factory interface, 10 demo txs with their balance changes (including the void pre-freeze vault swap being cleared), live config, a refused `execute`, a Semaphore proof verified live by the scam radar, the CCTP deposit, CI) |
| **Live** | web https://lifeboat-theta.vercel.app · API https://api-production-49a0475c.up.railway.app. `web:e2e` against the live pair: **27/27** (with Move in, "kept nothing" and the browser lock; /proof 24 claims in the browser), including the vault link made during onboarding, the live naira rate, PIN typed on a keyboard and `/proof` in the browser (2026-12-26) |

## Partial

- **CCTP "deposit from any chain":** run live on 2026-12-17 from Ethereum Sepolia: `cctp:e2e` PASS. 1 USDC was burned ([burn](https://sepolia.etherscan.io/tx/0x3e7019904719b60a3b64a2f656d4f8f93e5eb623927e420f18b7b97f54e23647)), Circle attested it, and `mint_and_forward` delivered 0.9999 USDC to the Lifeboat ([mint](https://stellar.expert/explorer/testnet/tx/c0e3f8a132d595be7f5e6498b29544db436765d3655485c038393ff140697e95)); checked by `/proof`. The Base Sepolia route uses the same code but hasn't been run live. Fixed the same day: the script's balance check read from an unfunded account, so it always saw 0; it now reads from the deployer and also checks Horizon.
- **Anchor completion inside a contract call:** the SDF test anchor marks a withdrawal as "error: Empty collection can't be reduced" when the payment is made inside a contract call (`execute` / `guardian_approve`). It completes payments whose top-level operation is the token transfer. The money arrives; the anchor's bookkeeping doesn't match it. Anchor-side, logged by `anchor:e2e`.
- **Alerts:** the Telegram bot [@UseLifeBoat_bot](https://t.me/UseLifeBoat_bot) runs on the live API (`/health` reports `telegram: true`, 2026-12-17); on 2026-12-28 a queued $15 transfer on test Lifeboat CC2LOYUZ… ([tx](https://stellar.expert/explorer/testnet/tx/6fc4e22363217d8af75a094dc925657485268f3bbcf1216a75b60f9218156dd5)) was delivered to a real Telegram chat with the Copilot line and the guardian-app button ([screenshot](screenshots/telegram-alert.png)). `/freeze` from a real chat is unit-tested, not yet used live. WhatsApp code is unit-tested but has no token. Web Push is live (subscription tested; delivery depends on the browser).
- **Guardian key encryption:** PRF (passkey) or passphrase. The browser e2e covers the passphrase path; the PRF path hasn't been automated, because Chrome's virtual authenticator doesn't provide PRF.
- **Practice mode** keeps owner, guardian, recovery and freeze keys on one device so one person can play both roles. The separate-device guardian flow (`/join`) is real and tested.
- **A recovered phone** starts owner-only. Settings → "Set up a duress PIN on this phone" makes a new decoy and proposes a new freeze-only key (48h, vetoable); until that change applies, the duress PIN opens the decoy but can't freeze the real wallet, and the app says so. Tested by `web:e2e` ("recovered phone" step) and two Rust tests; the 48h apply itself is covered in Rust, not in real time on testnet.
- **stellar.expert "verified source":** the release workflow reports each hash to stellar.expert's validation API (answer `{"ok":1}`), but we haven't seen a badge on the testnet contract pages. We don't claim one.
- **Stellar Registry:** published under `unverified/`. The verified namespace needs the registry manager's signature.
- **Anonymous scam reports in the app:** the guardian app's "Join" and "Report anonymously" buttons call the same `join` / `report_anon` that ran live from the script (above), but haven't been clicked live on testnet.

## Mocked or simulated

- Naira is display only, at a live rate: `GET /fx` takes the median of open.er-api.com and the jsDelivr currency-api, refreshed hourly (₦1,384.24 per $1 on 2026-12-16). Reflector's testnet FX oracle has no NGN feed.
- Practice money is testnet XLM from friendbot, through the relayer's faucet (rate-limited per IP).
- Test recipients (Bob, Landlord, robber) are fixed testnet addresses.
- The SDF test anchor stands in for a Nigerian anchor.

## Known issues

- RPC event retention is about 7 days, so the indexer can't backfill older history; stats cover that window.
- The 7-day recovery wait and the 180-day inheritance can't be shown on testnet in real time. Rust tests cover them with ledger-time jumps.
- **Fixed Dec 25 (from an outside review):**
  - Rescued money could be stuck if the robber kept the phone: the vault's owner key is fixed, and owner recovery only changes the account. New vaults from the app now also open with the Recovery Kit plus one guardian, and since v0.3.1 (Dec 28) that path pays only the linked Lifeboat (`recovery:e2e` steps 7–8, live on testnet). Vaults made before Dec 25 don't have this path, and the shared demo vault (redeployed Dec 26) never turned it on. On a recovered phone the kit + guardian withdrawal is an SDK call (`VaultClient.withdrawWithGuardian`), not yet a screen; practice mode has a button.
  - The vault's 180-day clock wasn't reset by "I'm still here" (it only reached the account). It now resets both, and the app warns when the vault's heir differs from the account's. Not covered by `web:e2e`.
- **Fixed Dec 26:**
  - That still left the vault's clock running while the owner used the app every day. The vault now links to its account (`link_account`, owner-signed, done during setup) and counts the owner as active at the later of its own clock and the account's. 8 new vault tests (threat model rows 50 and 52).
  - A claim voided by owner activity stayed stored and blocked every later claim, so one false start could lock the heir out for good, in both the account and the vault. A void claim is now replaced; a live one still blocks (row 51).
- **Design limit, not fixed:** a guardian-started recovery waits 7 days and only the owner can cancel it. An owner who can't respond for 7 days loses control to the proposed keys. Letting a second guardian veto is a contract change we haven't made (README, honest limits).
- `policy-proofs` re-runs the 9 policy unit tests, so `cargo test` counts them twice. The table above lists them separately.
- The SDF test anchor's form is a React page that can clear its inputs while it finishes loading. Scripts that fill it automatically (`anchor:e2e`, `web:e2e`) now wait for it to settle, check the values stuck and resubmit if needed (`scripts/lib/anchor-form.ts`). A person typing into it isn't affected.
- Fixed on 2026-12-16: after paying the anchor, the cash-out sheet waited without a time limit for the anchor to acknowledge, so a slow anchor could hide the receipt even though the payment was final. It now waits at most 45 s, then shows the receipt.
- The relayer's practice faucet allows 10 new Lifeboats per IP per hour (it was 5), so repeated live test runs from one machine can hit it. The app then shows "the sponsor's rate limit was hit".
- A stray Vercel project named `dist` was created by mistake during a redeploy. It's unused; the user can delete it.

## Not done

- **E4 mainnet:** not deployed; it needs the user's explicit approval.
- **Outside users:** none yet (2026-12-17: /stats shows 0 by outside visitors, 96 by us). The split is counted by source: the web app labels a Lifeboat "visitor" unless the device is marked as ours (`?team=1`); our test runs mark themselves, scripts send no label, and unlabelled or pre-label Lifeboats count as ours, so outside use can only be understated. Unit-tested (`services/indexer/test/sources.test.ts`), and `web:e2e` checks that a test run counts as ours (live) and an unmarked visitor counts as outside (`AS_VISITOR=1`, local API only). Plan to reach 5–10 real people: `docs/USER-INTERVIEWS.md`.
- **Real-user quotes:** none yet. We won't add any until real people have tried it.

## How to run everything

See README → How to run, and `AGENTS.md` for every command with its expected output.
