# Draft DoraHacks BUIDL (you submit it, not the agent)

Before submitting, check that every number and link matches `docs/STATUS.md`.

---

## Name
Lifeboat

## Tagline
Crypto has no undo button. Lifeboat adds one.

## Check every claim first (no install)
**https://lifeboat-theta.vercel.app/proof**: your browser checks 20 claims straight from Stellar testnet and GitHub. The deployed code is the attested release, the rescue paid only the vault, the factory has no admin function, and the vetoed transfer can't be executed. From a terminal: `bun run proof`.

## Links
- Live app (testnet): https://lifeboat-theta.vercel.app → "Try the 2-minute practice" (creates a real testnet Lifeboat with a passkey; no wallet needed)
- Repo: https://github.com/codemagician1949/lifeboat
- Video: *(add once recorded)*
- Threat model: https://github.com/codemagician1949/lifeboat/blob/main/docs/THREAT-MODEL.md

## What it is: one loop

A robber forces Mum to open her wallet. **Her duress PIN opens a real decoy that really pays**, while the real wallet freezes in silence. **Her son in London, her guardian, gets an alert that explains the risk**, vetoes the pending transfer and **rescues her money, which can go only to her own vault**. Every step of that loop runs on Stellar testnet, and every step is on the proof page.

The rest is what makes the loop safe:

- **Big transfers wait** (24h, 48h or 72h by size), and a guardian can veto them. Small ones are instant, within a rolling 24-hour USD cap.
- **A duress PIN** opens a real, funded decoy wallet, and at the same moment silently freezes the real one and alerts the guardian.
- **Rescue goes only to your own vault.** A guardian can veto, freeze, rescue or release early, but can never choose a destination or an amount. The vault needs two keys to spend.
- **The Guardian Copilot** explains each held transfer: a 0–100 risk score with reasons in English, Pidgin, Yorùbá, Hausa or Igbo. It advises only and holds no spending key.

## Who pays

- **First buyer: the family member abroad who already sends the money.** A son in London pays to protect his mother's wallet in Ibadan and is her guardian.
  - Nigeria received about $22bn in remittances in 2025 (CBN about $21.8bn; World Bank about $22.8bn).
  - Sending $200 to Sub-Saharan Africa costs about 8.5% on average (World Bank, Q3 2025).
- **Second buyer: Stellar wallets and remittance apps** paying out USDC in Nigeria. `@lifeboat/sdk` adds "Protected mode" in about 10 lines; they pay per protected account for the hosted relayer, alerts and Copilot.
- **Cost to serve, measured on testnet:**
  - The whole robbery story (15 transactions: deploy, transfers, veto, freeze, rescue, vault withdrawal) cost 2.98 XLM in fees, about $0.34.
  - A veto is about $0.012; a rescue about $0.0002.
- **Price hypothesis:** about $1.99 a month per protected parent, roughly an eighth of the fee on one $200 transfer.
  - It's untested. We have no paying users yet and say so.

## What's new

Spending limits, timelocks and guardians are old ideas (Argent, 2019). Three things here are new:

1. A **believable decoy** under duress that really pays, combined with a silent freeze. The contract never knows about duress.
2. **Vault-only rescue**, so a guardian can never redirect money.
3. An **explained veto**: the guardian sees why before deciding.

The keys that can rescue or change the rules are **ML-DSA-65** (Protocol 30, CAP-87). We don't pitch "quantum-safe": rescue is simply the most powerful action, so it uses the hardest key to forge.

## Features by tier (each feature's status is in the README)

- **Core, live on testnet and checked on /proof:** a big send waits → the guardian reads the Copilot → ML-DSA-65 veto, or rescue to the vault only; duress PIN → real decoy pays + silent freeze.
- **Key supporting, live:** rolling USD cap with an oracle median, 48h vetoable rule changes, early release with limits, two-key vault, passkeys, lost-phone recovery, a factory with no authority, verified build, Protected-mode SDK, SEP-24/45 naira cash-out (SDF test anchor), Parent mode in 5 languages, practice drills.
- **Also built:** muxed exchange deposits, scam radar, MCP (queue-only), air-gapped QR signing, keeper, Web Push (all live); Telegram/WhatsApp (needs a bot token); scheduled payments and inheritance (Rust-tested); CCTP (built, live run pending); Kani (8 of 9 proofs).

## How it's built

- **Soroban contracts** (soroban-sdk 30), deployed on testnet:
  - `lifeboat-account`: custom account; default-deny `__check_auth`; queue/veto/freeze/rescue; a 48h vetoable admin queue; scheduled payments; inheritance switch.
  - `lifeboat-vault`, `lifeboat-factory` (front-running-proof deploy, no authority afterwards), `price-guard` (Reflector + RedStone median), `scam-radar`.
- **Money in and out:** muxed `W…` exchange deposit addresses (CAP-84); USDC from Base or Ethereum via Circle CCTP V2 (built and unit-tested, not yet run live); naira top-up and cash-out through a SEP-24 anchor with SEP-45 contract-account sign-in. A cash-out is a transfer, so a big one waits.
- **Backend** (Railway, holds no user keys):
  - a relayer that sponsors fees;
  - an indexer;
  - alerts via Web Push (live); Telegram and WhatsApp are coded and unit-tested but need a bot token;
  - a keeper for TTLs and auto-execute;
  - the Copilot (rules engine, with optional Claude wording);
  - an MCP server that can only read, or request transfers that still wait.
- **PWA** (React, Tailwind, shadcn/ui, framer-motion): passkey sign-in, Parent mode, 5 languages, guided robbery and phone-theft drills, guardian mode with PRF-encrypted ML-DSA keys, and an air-gapped CLI using multi-part QR.

## Proof

*(Refresh these from docs/STATUS.md before submitting.)*

- Testnet replay of 22 demo scenes, with tx hashes in `deployments/testnet-demo.json`.
- `bun run proof` / `/proof`: 20 claims checked against public sources only.
- 43 attacks in the threat model, each with the test that proves the defence.
- Rust unit, property and fuzz tests; Kani proofs of the policy math.
- Browser e2e with a real WebAuthn passkey; backend and MCP e2e against the live API.
- Contracts built twice in CI, byte-identical, and released with build attestations. The testnet contracts are deployed from those release files.

## Honest limits

- Stellar transaction signatures are still Ed25519, so this doesn't make Stellar itself post-quantum.
- Queued transfers are visible on-chain.
- Duress mode protects money, not people.
- Non-English strings are not yet reviewed by native speakers.
- The CCTP path is built and unit-tested, but hasn't run end to end on testnet yet (the sender key needs gas).

The full list is in the README.

## Credits

- OpenZeppelin stellar-contracts (WebAuthn verifier).
- Starseal, Perch and nido (ML-DSA format).
- Reflector and RedStone (prices).
- Circle CCTP.
