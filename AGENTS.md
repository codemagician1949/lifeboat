# AGENTS.md: how an AI agent runs and checks this repo

Everything runs against **Stellar testnet**. No secrets are needed.

## Setup

```bash
bun install            # Bun ≥ 1.4
# contracts only: Rust ≥ 1.91 with target wasm32v1-none, stellar-cli 30.0.1
```

## Commands and expected output

| Command | Expected last lines | Time |
|---|---|---|
| `bun run verify` | `PASS: all 7 steps` | ~3 min |
| `SKIP_TESTNET=1 bun run verify` | `PASS: all 6 steps` (offline only) | ~1 min |
| `cargo test --workspace` | `test result: ok.` for each crate; 98 tests total | ~30 s |
| `bun test` | `28 pass` / `0 fail` | ~2 s |
| `bun run demo:e2e` | `PASS: 22 scenes on testnet in …s. Hashes in deployments/testnet-demo.json` | ~2 min |
| `API_URL=https://api-production-49a0475c.up.railway.app bun run services:e2e` | `PASS: 12 backend checks` | ~1 min |
| `WEB_URL=https://lifeboat-theta.vercel.app API_URL=https://api-production-49a0475c.up.railway.app bun run web:e2e` | `PASS: 8 browser checks` (needs Google Chrome) | ~2 min |
| `bun run demo` | `[api] lifeboat-api on :8787 …` then `Open http://localhost:5173` | 10 s |
| `curl https://api-production-49a0475c.up.railway.app/health` | `{"ok":true,"service":"lifeboat-api","network":"testnet",…}` | |

## Layout

- `contracts/`: `lifeboat-account` (the core: `__check_auth`, queue/veto/freeze/rescue, admin queue, schedules, inheritance), `lifeboat-vault`, `lifeboat-factory`, `price-guard`, `lifeboat-common` (pure policy math), `test-vectors`.
- `packages/sdk`: TypeScript client, canonical ML-DSA payload builder, relay client. `packages/cli`: guardian CLI.
- `services/`: relayer, indexer, alerts, keeper and copilot, served together by `services/api`.
- `apps/web`: the PWA (owner, guardian and decoy modes).
- `scripts/`: deploy, gate, demo, the three e2e suites, verify.
- `deployments/testnet.json`: contract IDs. `deployments/testnet-demo.json`: the last demo run's tx hashes.

## Rules

- Testnet only. Don't commit keys: the relayer key comes from `RELAYER_SECRET` or is generated per run.
- Refusals in the e2e output (`refused by the contract with X`) are simulations: the contract rejected the call and nothing was submitted. That is the expected result for those scenes.
