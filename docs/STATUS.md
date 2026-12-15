# STATUS (2026-12-16)

## Works, with proof

| Area | Proof |
|---|---|
| Contracts: account, vault, factory, price-guard | 98 Rust tests incl. 3 property tests; deployed on testnet (`deployments/testnet.json`) |
| Guardian ML-DSA-65 veto, freeze, rescue, early approval | `demo:e2e` on testnet, 22/22 scenes, hashes in `deployments/testnet-demo.json`; veto costs 4,396,319 CPU instructions |
| Decoy + silent freeze | `demo:e2e` scenes; `web:e2e` steps 7–8 in a real browser |
| Passkey owner signing from the browser | `web:e2e` with Chrome's virtual WebAuthn authenticator: real P-256 signatures accepted on-chain |
| Relayer (fees sponsored, allowlist, rate limits, faucet) | `services:e2e` 12/12 against Railway |
| Indexer, alerts feed, stats | `services:e2e` checks 6, 7, 12 |
| Copilot (rules, 5 languages; Claude wording optional) | `bun test` eval: 13 synthetic cases, precision/recall 100% |
| Guardian CLI incl. air-gapped request/sign/submit | manual testnet run (freeze tx `f6078005…`) |
| Deployment | web https://lifeboat-theta.vercel.app · API https://api-production-49a0475c.up.railway.app |

## Partial

- Scheduled payments, inheritance (account and vault), guardian removal, owner recovery: contract + tests only, no UI.
- Telegram alerts: code works with a bot token; no bot token is configured on the live API.
- Languages: Copilot only; app UI is English. Translations not yet reviewed by native speakers.
- Keeper: TTL extension and opt-in execute work; no decoy background activity.
- Practice mode puts owner, guardian and freeze keys on one device. No separate guardian invite/PRF flow.

## Not built

CCTP inflow, SEP-24 anchor ramp, muxed exchange deposits, scam radar, WhatsApp / Web Push, Parent mode, guided drills beyond onboarding, Protected-mode sample wallet, MCP server, Registry badge, Kani proofs, mainnet.

## Mocked

- NGN rate is fixed (1,550/USD).
- Practice money is testnet XLM from friendbot via the relayer's faucet.
- Test recipients (Bob, Landlord, Stranger) are fixed testnet addresses.

## Known issues

- The air-gapped CLI response (~9.6 KB) is too large for one QR code; it needs multi-part QR or a file.
- The indexer doesn't record plain SAC transfer events (instant sends, incoming payments); the app keeps a local log for those.
- RPC event retention is ~7 days, so the indexer can't backfill older history.

## How to run

See README → How to run, and AGENTS.md for exact commands and expected output.
