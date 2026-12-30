# AGENTS.md: how an AI agent runs and checks this repo

Everything runs against **Stellar testnet**. No secrets are needed: scripts make throwaway keys and fund them from friendbot.

## Setup

```bash
bun install            # Bun ≥ 1.4
# contracts only: Rust ≥ 1.91 with target wasm32v1-none, stellar-cli 30.0.1
# formal proofs only: cargo install --locked kani-verifier && cargo kani setup
```

## Commands and expected output

Offline:

| Command | Expected last lines | Time |
|---|---|---|
| `SKIP_TESTNET=1 bun run verify` | `PASS: all 7 steps` (fmt, build the account Wasm, clippy, cargo test, bun test, tsc, web build) | ~2 min |
| `cargo test --workspace` | `test result: ok.` for each crate; 160 tests in total. **On a fresh copy, build the account Wasm first** (`stellar contract build --package lifeboat-account`, or run `verify` above, which does it): the factory tests embed it, and without it they fail with `No such file or directory` | ~1 min |
| `bun test` | `117 pass` / `0 fail` (17 files) | ~3 s |
| `LIFEBOAT_PROPTEST_CASES=10000 cargo test -p lifeboat-account --release test_props` | `test result: ok. 3 passed; 0 failed` (the 3 property invariants, 10,000 random cases each; CI runs 500) | ~15 min (860 s on our laptop) |
| `bun run proof` | 24 lines starting `✔`, then `PASS: 24/24 claims checked` (reads testnet RPC, Horizon, GitHub and the live API; no keys. GitHub allows 60 unauthenticated API calls an hour: set `GITHUB_TOKEN` if you run it often. If that limit is used up, the GitHub-based checks print `–` with `not checked: GitHub rate limit, set GITHUB_TOKEN` and the summary reads `PASS: 16/24 claims checked, 8 skipped`, exit code 0: skipped isn't failed) | ~20 s |
| `bun run fees` | One line per demo transaction with the fee Horizon recorded, then `TOTAL: 19 transactions, 1.8873729 XLM (≈ $0.2066)` for the Dec 29 demo (reads Horizon only; no keys) |
| `bun run ux:audit` | Needs `bun run api` and the web preview (as `web:e2e`). One line per check, ending `PASS: 55 checks passed, 0 failures, 5 warnings` (the warnings are untranslated strings). Writes `.lifeboat/ux-audit.json` and screenshots in `.lifeboat/ux/` |
| `cargo kani -p policy-proofs -j 4 --output-format terse` | `Complete - 35 successfully verified harnesses, 0 failures, 35 total.` | ~10 min with 5 threads; the slowest, `rolling_cap_slot_00`, ~5 min |

Testnet (each run deploys fresh Lifeboats and prints stellar.expert links):

| Command | Expected last lines | Time |
|---|---|---|
| `bun run verify` | `PASS: all 15 steps`: including `proof` and CCTP (on a fresh clone without the funded EVM key, CCTP reports SKIPPED and the summary reads `PASS: all 14 steps (1 skipped)`). A fresh clone makes its own throwaway testnet keys in `.lifeboat/`; the demo replay and the anchor test then deploy their own vault, decoy and Lifeboat instead of using the shared demo ones (checked from a clean clone on Dec 21) | ~8 min |
| `bun run demo:e2e` | `PASS: 29 scenes on testnet in …s. Hashes in deployments/testnet-demo.json` | ~2 min |
| `bun run deposit:e2e` | 3 `✔` lines (balance +25 XLM, recipient is the C-address, `to_muxed_id`), then `PASS` | ~30 s |
| `bun run migrate:e2e` | A plan line (moves 9998 XLM, 2 XLM stays), 2 `✔` lines (Lifeboat +9998 XLM, old wallet keeps its reserve), then `PASS` | ~30 s |
| `bun run example:protected` | `PASS: 5 checks` | ~1 min |
| `bun run airgap:e2e` | `PASS: 5 checks` (the guardian response is carried by 10 QR codes) | ~1 min |
| `bun run recovery:e2e` | `PASS: 6 checks` | ~1 min |
| `bun run anchor:e2e` | `6/6 passed  PASS`. It may also log the test anchor's own "Empty collection" status for a withdrawal paid inside a contract call; that's the anchor's bookkeeping, see README | ~2 min |
| `bun run zk:live` | 4 `✔` lines (a real Semaphore proof verified by the testnet radar with its CPU cost and tx; refused for another address; a depth-1 proof verifies; group size), then `PASS: 4/4`. Sends one transaction with the deployer key from `~/.lifeboat`; without that key, `bun run proof` re-checks the same proof read-only | ~15 s |
| `bun run zk:browser` (needs `bun run web` running, and Google Chrome) | `✔ Chrome built the proof in … ms`, the radar verifies it, refuses it for another address, `PASS` | ~20 s |
| `bun run cctp:e2e` | With the funded key: approve, `depositForBurnWithHook`, `Circle attested: 1 USDC, fee 0.0001`, `mint_and_forward`, `Lifeboat USDC +0.9999`, `Horizon: forwarder → Lifeboat 0.9999000 USDC`, `PASS`. Without a funded key (a fresh clone): `SKIPPED` (exit code 2) | ~1 min |

Against the live backend (`API=https://api-production-49a0475c.up.railway.app`):

| Command | Expected last lines | Time |
|---|---|---|
| `curl $API/health` | `{"ok":true,"service":"lifeboat-api","network":"testnet",…}` | |
| `API_URL=$API bun run services:e2e` | `PASS: 20 backend checks` | ~2 min |
| `API_URL=$API bun run mcp:e2e` | `8/8 PASS` | ~1 min |
| `WEB_URL=https://lifeboat-theta.vercel.app API_URL=$API bun run web:e2e` | `PASS: 27 browser checks` (needs Google Chrome) | ~5 min |
| `bun run web:e2e` (local: `bun run api` and `vite preview` in `apps/web`) | `PASS: 27 browser checks` | ~5 min |
| `bun run demo` | `[api] lifeboat-api on :8787 …` then `Open http://localhost:5173` | 10 s |

`bun run verify` also runs `services:e2e` and `mcp:e2e` when `API_URL` is set, `web:e2e` when `WEB_URL` is set, and Kani when `KANI=1` is set.

Note: the relayer's practice faucet is rate-limited per IP (10 new Lifeboats an hour). Running `web:e2e` against the live API many times in an hour fails at onboarding with the app's own message, "rate limit".

## Layout

- `contracts/`
  - `lifeboat-account`: the core. `__check_auth`, queue/veto/freeze/rescue, admin queue, schedules, inheritance, recovery.
  - `lifeboat-vault`, `lifeboat-factory`, `price-guard`, `scam-radar`.
  - `lifeboat-common`: the pure policy math.
  - `policy-proofs`: Kani harnesses on that same file.
  - `test-vectors`.
- `packages/sdk`: TypeScript client, canonical ML-DSA payload builder, relay client, CCTP, SEP-45/24, QR and recovery codes.
- `packages/cli`: the guardian CLI (`lifeboat --help`): keygen, veto/freeze/rescue/recover, air-gapped `request` / `sign` / `submit`.
- `services/`: relayer, indexer, alerts, keeper, copilot and mcp. They're served together by `services/api`.
- `apps/web`: the PWA (owner, guardian, decoy and recovery modes).
- `examples/protected-wallet`: "Protected mode" added to a plain wallet.
- `scripts/`: deploy, gate, demo and the e2e suites, plus `verify`.
- `deployments/testnet.json`: contract IDs, Wasm hashes, the release and Registry records. `deployments/testnet-demo.json`: the last demo run's tx hashes.
- `.github/workflows/`: `ci.yml` (every push) and `release-contracts.yml` (tags: reproducible, attested Wasm).

## Rules

- Testnet only. Don't commit keys: the relayer key comes from `RELAYER_SECRET` or is generated per run.
- Refusals in the e2e output (`refused by the contract with X`) are simulations. The contract rejected the call and nothing was submitted. That's the expected result for those scenes.
