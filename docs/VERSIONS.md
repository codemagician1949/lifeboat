# VERSIONS.md — pinned toolchain

Checked against crates.io / npm / GitHub on 2026-12-15. Network: Stellar **testnet, Protocol 30 ("Bell")**.

## Toolchain

| Tool | Version | Notes |
|---|---|---|
| rustc / cargo | 1.97.1 | soroban-sdk 30 needs ≥ 1.91 |
| Wasm target | `wasm32v1-none` | target used by `stellar contract build` |
| stellar-cli | 30.0.1 | soroban-sdk 30 contracts **must** be built with cli ≥ 30.0.0 |
| bun | 1.4.2 | |
| node | 25.6.0 | used only by tools that need it |

## Contracts (Rust)

| Crate | Version | Why |
|---|---|---|
| `soroban-sdk` | **30.0.0** | First SDK with `ml_dsa_{44,65,87}_verify` (CAP-87) and muxed contract addresses (CAP-84) |
| `stellar-accounts` (OpenZeppelin) | git `OpenZeppelin/stellar-contracts` @ **`a3725b841f2209cb686e7597258b71e852c928f1`** | The merge commit of PR #1021 ("Bump soroban-sdk to 30.0.0", merged 2026-12-14). The newest crates.io release (0.8.0) is still on soroban-sdk ^28, which can't link with sdk 30. MIT licensed. **We use only its WebAuthn verifier** (`verifiers::webauthn::verify` + `WebAuthnSigData`). Move to the crates.io release once one is published on sdk 30. |
| `fips204` (dev only) | 0.5.1 | Makes ML-DSA-65 keys and signatures in tests. The same crate Starseal uses for its tests |
| `p256` (dev only) | 0.13.2 | Software passkey (secp256r1) for tests. Same version as OZ's dev-dependency |
| `ed25519-dalek` (dev only) | 2.1.1 | Freeze-only key signatures in tests |
| `proptest` (dev only) | 1.x | Property tests for the invariants (CLAUDE.md §6) |

## Deviation from the CLAUDE.md §4 default (recorded as required)

CLAUDE.md §4 says to build on the OZ smart account and its policies. We build **our own `CustomAccountInterface`** and reuse only OZ's WebAuthn verifier and wire format. Reasons:

1. Lifeboat's rules depend on account-wide state that OZ's per-context-rule policies don't model:
   - freeze;
   - **two** USD-denominated rolling 24h buckets across *all* tokens, priced by an oracle;
   - contacts with a 24h activation;
   - default-deny for every context, plus the approve rules.

   OZ's `spending_limit` policy is per-token, counted in ledgers, and capped at 815 history entries.
2. The guardian paths (veto, rescue, freeze, early approval) are explicit contract calls signed with ML-DSA-65 and a replay-proof digest (CLAUDE.md §5.1). They aren't `__check_auth` signers.
3. Default deny is easier to audit and to fuzz when the whole decision lives in one function.

The owner's passkey signatures use **OZ's audited WebAuthn verification** unchanged, so wallets and the Smart Account Kit can produce them the same way.

## Off-chain (TypeScript)

| Package | Version |
|---|---|
| `@stellar/stellar-sdk` | 17.5.0 |
| `@noble/post-quantum` | 0.8.0 (pinned once the cross-language test vectors match) |
| `@noble/hashes` | 2.5.0 |
| `@noble/curves` | for the software passkey in scripts |
| ~~`@openzeppelin/relayer-plugin-channels`~~ | evaluated on day 1, **not used**: see docs/ARCHITECTURE.md → "Official packages, and why anything is custom" |

## External contracts on testnet (read-only use)

| What | Contract ID |
|---|---|
| Reflector CEX/DEX feed (XLM, USDC, EURC; 14 decimals; 300 s) | `CCYOZJCOPG34LLQQ7N24YXBM7LL62R7ONMZ3G6WZAAYPB5OYKOMJRN63` |
| Reflector FX feed (EUR) | `CCSSOHTBL3LEWUCBBEB5NJFC2OKFRC74OWEIJIZLRJBGAAU4VMU5NV4W` |
| RedStone multi-feed adapter (XLM, USDC; 8 decimals; ms timestamps) | `CBIHT4HVRIT5OMVLSXZ44J2ZAXYBDDGOSCN3LTN2DOC6SWHDS5IP6BK3` |
| Chainlink data-feeds proxy | `CBUF6IADAWPWIDWRTHJNINKXHG2UTIQ6TU2F2HRAXWAI7OT3KJPKK6O4` |
| Circle CCTP CctpForwarder | `CA66Q2WFBND6V4UEB7RD4SAXSVIWMD6RA4X3U32ELVFGXV5PJK4T4VSZ` |

See `docs/VERIFY.md` for how each was checked.

## Web app and deployment (added 2026-12-16)

| Package | Version | Note |
|---|---|---|
| React | 19 | **Deviation:** CLAUDE.md §4 says React 18. The current Vite + shadcn templates target 19; nothing we use needs 18 |
| Vite | 8.4 | |
| Tailwind CSS | 4 (`@tailwindcss/vite`) | |
| shadcn/ui | style `base-nova` (Base UI primitives) | |
| framer-motion | 15 | |
| TypeScript | 7.0 | `baseUrl` removed in TS 7; we use `paths` only |
| `@anthropic-ai/sdk` | 1.21.0 | Copilot; server-side refusal fallback enabled |
| `playwright-core` | 1.66.0 | browser e2e with Chrome's virtual WebAuthn authenticator |

Hosting: API on Railway (Dockerfile, `oven/bun:1.4.2-slim`, SQLite on a volume); web on Vercel (static build).

## Added during Phase B (2026-12-16)

| Package / tool | Version | Where | Note |
|---|---|---|---|
| `viem` | 2.58.13 | SDK (CCTP), `scripts/cctp-e2e.ts` | Base Sepolia `depositForBurnWithHook` |
| `@modelcontextprotocol/sdk` | 1.32.2 | `services/mcp` | stdio MCP server |
| `zod` | 3.25.x | `services/mcp` | tool input schemas |
| `web-push` | 4.0.0 | `services/alerts` | VAPID Web Push |
| `qrcode` | 1.5.x | `packages/cli` | multi-part QR PNGs and terminal QR |
| Kani (`cargo-kani`) | 0.67.0 | `contracts/policy-proofs` | proofs of the policy math (CBMC, CaDiCaL) |
| Release workflow | own (`.github/workflows/release-contracts.yml`) | GitHub Actions | Rust 1.97.1 + stellar-cli 30.0.1 pinned; builds twice and requires identical bytes; `actions/attest-build-provenance@v2`. **Deviation:** stellar.expert's `soroban-build-workflow` pins stellar-cli 28.1.0, and soroban-sdk 30's build script refuses CLIs older than 30 (`soroban-sdk requires stellar-cli v30.0.0+`, seen in our run 49789751736), so we replicate its steps, including the hash report to stellar.expert |
| `stellar-registry-cli` | 0.3.2 | `stellar registry …` | Stellar Registry publishing |

## Checked on 2026-12-17 (judge-feedback pass)

| Question | Answer | Consequence |
|---|---|---|
| Is there an official JS SEP-45 client? | No. `@stellar/stellar-sdk` 17.5.0 has none, and `@stellar/typescript-wallet-sdk` 6.0.0 (published 2026-12-04) implements SEP-10 only, which is for `G…` accounts | We keep our own SEP-45 client (`packages/sdk/src/anchor.ts`), tested against SDF's test anchor by `anchor:e2e`. We'll switch if an official one ships |
| Does Reflector's testnet FX oracle (`CCSSOHTB…V4W`) quote NGN? | No. Its assets are EUR, GBP, CHF, CAD, MXN, ARS, BRL, THB, XAU | The naira display rate comes from two public HTTP sources via `GET /fx` (median, sanity band, divergence flag). It's display only |
| USD/NGN on 2026-12-16 | open.er-api.com 1386.72; currency-api (jsDelivr) 1381.76 | The old fixed 1,550 was about 12% off; replaced by the live rate |
| Release asset digests | GitHub's API reports a `sha256:` digest for each release asset, equal to `SHA256SUMS` | `bun run proof` and `/proof` compare on-chain code against GitHub's own digest |

## Anonymous scam reports (added 2026-12-17)

| Package / tool | Version | Where | Note |
|---|---|---|---|
| `soroban-poseidon` | 30.0.0 (crates.io, SDF) | `contracts/scam-radar` | circomlib-compatible Poseidon (T=3, BN254 Fr) for the on-chain LeanIMT; pulls `soroban-sdk/hazmat-crypto` |
| `hex-literal` | 0.4 | `contracts/scam-radar` | embedded verification keys and test proofs |
| BN254 host functions | soroban-sdk 30 (`env.crypto().bn254()`) | `contracts/scam-radar` | `g1_add`, `g1_mul`, `pairing_check` for Groth16 |
| `@semaphore-protocol/identity`, `group`, `proof` | 4.14.5 | `packages/sdk/src/radar-zk.ts` | loaded lazily; pull in `snarkjs` 0.7.5 and fetch the proving key for the group's depth on first use |
| Semaphore v4 verification keys | `semaphore-protocol/semaphore` tag v4.14.0, `packages/proof/src/verification-keys.json` (sha256 `d96ec605…`) | `contracts/scam-radar/src/semaphore_vk.rs` | the official trusted-setup keys; depths 1–10 embedded (groups up to 1,024 members) |

- **Runtime note:** `snarkjs` hangs under Bun 1.4 (its worker threads spin), so `scripts/zk-fixture.ts` runs under Node (`bun run zk:fixture`). Browsers are fine (`zk:browser`).
- **Not post-quantum:** BN254 pairings and Groth16 can be broken by a large quantum computer. We use them only for the advisory anonymous reports; every path that moves money or changes rules uses ML-DSA-65.
- **Pattern reference:** [edenbd1/semaphore-stellar](https://github.com/edenbd1/semaphore-stellar) (MIT, soroban-sdk 29) for Soroban's BN254 encoding (G2 as `c1‖c0`) and canonical public inputs. Its group root is pushed by an admin; ours is computed on-chain.
