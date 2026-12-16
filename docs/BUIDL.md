# Draft DoraHacks BUIDL (you submit it, not the agent)

Before submitting, check that every number and link matches `docs/STATUS.md`.

---

## Name
Lifeboat

## Tagline
Crypto has no undo button. Lifeboat adds one.

## Links
- Live app (testnet): https://lifeboat-theta.vercel.app
- Repo: https://github.com/codemagician1949/lifeboat
- Video: *(add once recorded)*
- Threat model: https://github.com/codemagician1949/lifeboat/blob/main/docs/THREAT-MODEL.md

## What it is

Lifeboat is a Stellar smart wallet for families who receive and save dollars. It adds an undo window and a trusted person to every large payment:

- **Big transfers wait** (24h, 48h or 72h by size), and a guardian can veto them. Small ones are instant, within a rolling 24-hour USD cap.
- **A duress PIN** opens a real, funded decoy wallet, and at the same moment silently freezes the real one and alerts the guardian.
- **Rescue goes only to your own vault.** A guardian can veto, freeze, rescue or release early, but can never choose a destination or an amount. The vault needs two keys to spend.
- **The Guardian Copilot** explains each held transfer: a 0–100 risk score with reasons in English, Pidgin, Yorùbá, Hausa or Igbo. It advises only and holds no spending key.

## Who it's for

Remittance families first: a son in London is the guardian of his mother's wallet in Ibadan. Then savers in emerging markets facing "one chance" robberies, phone snatching, SIM swaps and urgent scam calls. Then wallets: `@lifeboat/sdk` adds "Protected mode" to any Stellar wallet in about 10 lines.

## What's new

Spending limits, timelocks and guardians are old ideas (Argent, 2019). Three things here are new:

1. A **believable decoy** under duress that really pays, combined with a silent freeze. The contract never knows about duress.
2. **Vault-only rescue**, so a guardian can never redirect money.
3. An **explained veto**: the guardian sees why before deciding.

The keys that can rescue or change the rules are **ML-DSA-65** (Protocol 30, CAP-87). We don't pitch "quantum-safe": rescue is simply the most powerful action, so it uses the hardest key to forge.

## How it's built

- **Soroban contracts** (soroban-sdk 30), deployed on testnet:
  - `lifeboat-account`: custom account; default-deny `__check_auth`; queue/veto/freeze/rescue; a 48h vetoable admin queue; scheduled payments; inheritance switch.
  - `lifeboat-vault`, `lifeboat-factory` (front-running-proof deploy, no authority afterwards), `price-guard` (Reflector + RedStone median), `scam-radar`.
- **Money in and out:** muxed `W…` exchange deposit addresses (CAP-84); USDC from Base via Circle CCTP V2; naira top-up and cash-out through a SEP-24 anchor with SEP-45 contract-account sign-in. A cash-out is a transfer, so a big one waits.
- **Backend** (Railway, holds no user keys):
  - a relayer that sponsors fees;
  - an indexer;
  - alerts via Telegram, WhatsApp and Web Push;
  - a keeper for TTLs and auto-execute;
  - the Copilot (rules engine, with optional Claude wording);
  - an MCP server that can only read, or request transfers that still wait.
- **PWA** (React, Tailwind, shadcn/ui, framer-motion): passkey sign-in, Parent mode, 5 languages, guided robbery and phone-theft drills, guardian mode with PRF-encrypted ML-DSA keys, and an air-gapped CLI using multi-part QR.

## Proof

*(Refresh these from docs/STATUS.md before submitting.)*

- Testnet replay of 22 demo scenes, with tx hashes in `deployments/testnet-demo.json`.
- 40 attacks in the threat model, each with the test that proves the defence.
- Rust unit, property and fuzz tests; Kani proofs of the policy math.
- Browser e2e with a real WebAuthn passkey; backend and MCP e2e against the live API.
- Contracts built twice in CI, byte-identical, and released with build attestations. The testnet contracts are deployed from those release files.

## Honest limits

- Stellar transaction signatures are still Ed25519, so this doesn't make Stellar itself post-quantum.
- Queued transfers are visible on-chain.
- Duress mode protects money, not people.
- Non-English strings are not yet reviewed by native speakers.
- The CCTP path is built and unit-tested, but its live e2e needs a funded Base Sepolia key.

The full list is in the README.

## Credits

- OpenZeppelin stellar-contracts (WebAuthn verifier).
- Starseal, Perch and nido (ML-DSA format).
- Reflector and RedStone (prices).
- Circle CCTP.
