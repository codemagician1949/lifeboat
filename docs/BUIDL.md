# Draft DoraHacks BUIDL (you submit it, not the agent)

Before submitting, check that every number and link matches `docs/STATUS.md`.

**Rule for this text:** if a judge can't reach a feature in the live app or check it with a link (a transaction, /proof, or a test file), it isn't in this description.

---

## Name
Lifeboat

## Tagline
Lifeboat protects people who can be forced to hand over their wallet.

## The problem

In Lagos, "one chance" is a bus that isn't a bus: once you're inside, they take your phone, unlock it and make you send everything. Crypto makes it worse, because a transfer is final in five seconds and there's no undo.

Remittance families are the most exposed. A son in London sends dollars home; his mother receives USDC on a phone that can be snatched, SIM-swapped or used under force. Scam calls ("send it now, it's urgent") work the same way.

## How it works

A robber forces Mum to open her wallet. Every step below runs on Stellar testnet, and every step is on the proof page. The recorded run (`demo:e2e`) plays these as separate scenes in a different order: the veto stops a phone thief's transfer first, then the duress scene runs the decoy and the freeze, then the rescue.

1. **Duress PIN.** She types her second PIN, the one she gives a robber.
2. **Decoy.** It opens a real, funded decoy wallet that looks identical and really pays.
3. **Silent freeze.** In the same tap, the phone sends a freeze signed by its freeze-only key and alerts her guardian. Online, it's confirmed on-chain in seconds; offline, it's retried until the chain says frozen.
4. **Guardian veto.** Big transfers wait (24h, 48h or 72h by size; small ones are instant, within a rolling 24-hour USD cap). Her son in London, her guardian, vetoes the pending transfer.
5. **Rescue goes only to your own vault.** A guardian can veto, freeze, rescue or release early, but can never choose a destination or an amount. The vault needs two keys to spend: the offline Recovery Kit plus the owner's passkey, or plus one guardian if the phone is gone. With a guardian as the second key, the vault pays only the owner's own Lifeboat (v0.3.1). The one exception is owner recovery: a guardian-started recovery waits 7 days and the owner can cancel it from any device; if nobody cancels, the new keys become the owner. The owner's own two keys (kit + passkey) pay anywhere, so the kit should be kept away from the phone.

It's an undo window, not a time machine: a big transfer waits, and while it waits a guardian can stop it. A payment that already went through, such as an instant one within the daily limit, is final.

**What's new.** Spending limits, timelocks and guardians are old ideas (Argent, 2019). What's new is guarantees the contract enforces, not an AI layer:

1. A **believable decoy** under duress that really pays, combined with a silent freeze. The contract never knows about duress.
2. **Vault-only rescue**, so a guardian can never redirect money.
3. **Guardian powers that hold up under pressure.** Early release is blocked for 24 hours after any freeze or unfreeze, and above $1,000 it needs two guardians, because "approve it now, it's urgent" is exactly what a robber or scammer forces.

Guardian keys are **ML-DSA-65** (Protocol 30, CAP-87): a guardian vetoes, freezes, rescues to the vault, and co-signs any code upgrade. The vault's offline recovery key is ML-DSA-65 too, but it does none of that: it is one of the two keys that open the vault (with the owner's passkey). We don't pitch "quantum-safe": rescue is simply the most powerful action, so it uses the hardest key to forge. The owner's passkey (P-256), the freeze-only key (Ed25519) and Stellar transaction signatures (Ed25519) are not post-quantum.

## Key features

- **Core, live on testnet and checked on /proof:** duress PIN → real decoy pays + silent freeze → a big send waits → ML-DSA-65 veto → rescue to the vault only.
- **Key supporting, live:** move an existing Stellar wallet in (Freighter or a test wallet's phrase; [sweep tx](https://stellar.expert/explorer/testnet/tx/c74a6b6d6893930de410193c0863b410269d527f3e550ff62830d8f967e593bf); the page can only reach listed servers), rolling USD cap with an oracle median, 48h vetoable rule changes, early release with limits, two-key vault, passkeys, lost-phone recovery, a factory with no authority, verified build, Protected-mode SDK, Parent mode in 5 languages, practice drills.

**More features** (none of these is the main flow):

- **A helper for the guardian, not the innovation:** the Guardian Copilot explains each held transfer with a 0–100 risk score and reasons in English, Pidgin, Yorùbá, Hausa or Igbo. Its rules engine works with no AI key; an LLM only rewords it. It advises only and holds no spending key.
- **Also built, live:** USDC in from Ethereum Sepolia via Circle CCTP ([burn](https://sepolia.etherscan.io/tx/0x3e7019904719b60a3b64a2f656d4f8f93e5eb623927e420f18b7b97f54e23647), [mint](https://stellar.expert/explorer/testnet/tx/c0e3f8a132d595be7f5e6498b29544db436765d3655485c038393ff140697e95); in the app: home screen → Any chain), SEP-24/45 naira cash-out (SDF test anchor), muxed exchange deposits, scam radar (with anonymous zero-knowledge reports, run live; see Proof below), air-gapped QR signing, keeper, Web Push, Telegram bot [@UseLifeBoat_bot](https://t.me/UseLifeBoat_bot).
- **Agents (MCP):** an AI agent can read status and request a transfer, and that's all. A request waits like any big send, so an agent can't move money or change a rule.
- **In the contracts, proven by tests (not in the app):** scheduled payments and the inheritance switch (Rust tests, linked from the [threat model](https://github.com/codemagician1949/lifeboat/blob/main/docs/THREAT-MODEL.md)); Kani proofs of the policy math (35/35 verified, including the rolling cap over any exact 24 hours).

## Tech stack

- **Soroban contracts** (soroban-sdk 30), deployed on testnet:
  - `lifeboat-account`: custom account; default-deny `__check_auth`; queue/veto/freeze/rescue; a 48h vetoable admin queue; scheduled payments; inheritance switch.
  - `lifeboat-vault`, `lifeboat-factory` (front-running-proof deploy, no authority afterwards), `price-guard` (Reflector + RedStone median), `scam-radar`.
- **Money in and out:** muxed `W…` exchange deposit addresses (CAP-84); USDC from Ethereum Sepolia via Circle CCTP V2 (run live, on /proof); naira top-up and cash-out through a SEP-24 anchor with SEP-45 contract-account sign-in. A cash-out is a transfer, so a big one waits.
- **Backend** (Railway; holds no spending keys. If you turn on chat /freeze or Copilot auto-freeze, it holds a freeze-only key, which can't move money):
  - a relayer that sponsors fees;
  - an indexer;
  - alerts via Web Push and a Telegram bot (both live);
  - a keeper for TTLs and auto-execute;
  - the Copilot (rules engine, with optional Claude wording);
  - an MCP server that can only read, or request transfers that still wait: it can't move money.
- **PWA** (React, Tailwind, shadcn/ui, framer-motion): passkey sign-in, Parent mode, 5 languages, guided robbery and phone-theft drills, guardian mode with PRF-encrypted ML-DSA keys, and an air-gapped CLI using multi-part QR.

## Hackathon requirements

- **Public repo with an honest README:** https://github.com/codemagician1949/lifeboat (what's done, partial and not done is listed in the README; MIT licence).
- **Runs on Stellar testnet.** Contracts, deployed from the attested v0.3.2 release:
  - Factory: `CAAZSQYFGEJUH6SD2PSXZDRQJWGBVKBNIJHOLTOZIBGJEVZJKLHWLVQQ`
  - Demo Lifeboat (Mum, the recorded Dec 29 run; the key transactions below and /proof use it): `CBETDKL5ALV2VXCIA4EDRIM36MY2NJWGMREM7SNYE53KMHCNTD5MKSQJ`
  - A second account made by the deploy script (same v0.3.2 Wasm): `CBJPK2WCE6EC6BZYUDWFR3PQJHAQT3CXYQBZLTT3I3H775KEYAB7M6NY`
  - Decoy: `CBYC465RI5KFPVUKOHSI4VHOOAKALC33RT2RHQ63W3WKYKXTVCLW3NWT`
  - Vault: `CAACMK5MPGPLR3BKOI47REEZWCWPART67MC4IEQFYAV45UQVGOIISE7F`
  - Price guard: `CCYEL5IEJXRRRHW5T3OJ62ADXPLRA2QBNJO2EIOVAN3W5TLNMW4SCZKQ`
  - Scam radar: `CAOGLKY6DVC4E4D4VZ54IGE4KTY7VH5Z73AYRHLIIO7IUYEKHQP4TNVI`
- **Key demo transactions:** [guardian veto](https://stellar.expert/explorer/testnet/tx/52d1663a65f01c1a0f9bbbe43c3e0dedd081ab7521b4f2529e74e150c1548148), [decoy pays the robber](https://stellar.expert/explorer/testnet/tx/e2ac78939f713d48c157c5ea2fd0f80db928ae35317edbf3a730d56de57c713b), [silent freeze](https://stellar.expert/explorer/testnet/tx/0a089167b873dece572c7baef667c8b9b715061d5176c3ea45fb0ab9beeca33c), [rescue to the vault](https://stellar.expert/explorer/testnet/tx/04dba6ea1a0306e1a419f375547cecee93c5f3f8cd79206e1f8885e2798f1478). All 19 are in `deployments/testnet-demo.json`.
- **How to run:** `bun install && bun run demo` starts the app and API against the deployed testnet contracts. `bun run demo:e2e` replays all 29 scenes on testnet in about 2 minutes.
- **Live app (testnet):** https://lifeboat-theta.vercel.app → "Try the 2-minute practice" (a real testnet Lifeboat with a passkey; no wallet needed).
- **Video (3 min):** https://youtu.be/LJv958fR5mw (the video was recorded on Dec 26 with the v0.3.0 build: its proof page shows 24 checks and an XLM rescue; the live proof page now checks 25 claims against the v0.3.2 contracts)
- **Threat model:** https://github.com/codemagician1949/lifeboat/blob/main/docs/THREAT-MODEL.md

**Check the claims first (no install).** **https://lifeboat-theta.vercel.app/proof**: your browser checks 25 claims straight from Stellar testnet and GitHub. The deployed code is the attested release, the rescue paid only the vault, the factory has no admin function, the vetoed transfer can't be executed, and this page can't send your data to unlisted servers. From a terminal: `bun run proof` (the 24 that don't need a browser).

**Proof**

- Testnet replay of 29 demo scenes (Dec 29, v0.3.2), with tx hashes in `deployments/testnet-demo.json`.
- `/proof`: 25 claims checked in your browser against public sources only (`bun run proof`: the 24 that don't need a browser).
- 63 attacks in the threat model, each with the test that proves the defence. The last seven came from an outside security review on Dec 29; all were fixed in release v0.3.2 and the testnet contracts redeployed from it.
- Anonymous scam report run live on testnet: guardian [join](https://stellar.expert/explorer/testnet/tx/8202f1afc701c272b727d59b96c1369324ecd9359e2a0abf483f0cf8dd2b490f), then a [report with a zero-knowledge proof](https://stellar.expert/explorer/testnet/tx/ba85e5fa58a392c3c4309d46b6e15644b3cd02cc86a8b9a1ecb16e4e7b9f2a3e) that doesn't reveal which Lifeboat sent it (Dec 24, on the previous radar contract; the Dec 29 redeploy started a new, empty group).
- Rust unit, property and fuzz tests; Kani proofs of the policy math.
- Browser e2e with a real WebAuthn passkey: 27/27 against the live site, including Move in with every request and all storage searched for the phrase. Backend and MCP e2e against the live API.
- Contracts built twice in CI, byte-identical, and released with build attestations. The testnet contracts are deployed from those release files.

## Who pays

- **First buyer: Stellar wallets and remittance apps** paying out USDC in Nigeria. `@lifeboat/sdk` adds "Protected mode" in about 10 lines; they pay per protected account for the hosted relayer, alerts and Copilot.
- **Second buyer: the family member abroad who already sends the money.** A son in London pays to protect his mother's wallet in Ibadan and is her guardian.
  - Nigeria received about $22bn in remittances in 2025 (CBN about $21.8bn; World Bank about $22.8bn).
  - Sending $200 to Sub-Saharan Africa costs about 8.5% on average (World Bank, Q3 2025).
- **Cost to serve, measured on testnet:**
  - The whole Dec 29 demo (19 transactions: deploy, transfers, veto, freeze, rescue, vault withdrawal and more) cost 1.887 XLM in fees, about $0.21, recomputed from Horizon with `bun run fees`. Fees vary between runs (0.85–3.07 XLM so far).
  - A veto is about $0.005; a rescue about $0.002.
- **Price hypothesis:** about $1.99 a month per protected parent, roughly an eighth of the fee on one $200 transfer.
  - It's untested. We have no paying users yet and say so.

## Traction (honest)

No one outside the team has used Lifeboat yet. Every Lifeboat so far comes from our test runs, scripts and devices. /stats lists 4 as unlabelled (Dec 31): those are our own review's test signups, not users. [/stats](https://lifeboat-theta.vercel.app/stats) splits Lifeboats by who made them, counted so outside use can only be understated. We're running 2-minute practice sessions with real people now (plan: `docs/USER-INTERVIEWS.md`) and will add only what they actually say, with consent.

## Honest limits

- Stellar transaction signatures are still Ed25519, so this doesn't make Stellar itself post-quantum.
- Queued transfers are visible on-chain.
- Duress mode protects money, not people.
- CCTP has run live from Ethereum Sepolia; the Base Sepolia route hasn't been run live.

The full list is in the README.

## Credits

- OpenZeppelin stellar-contracts (WebAuthn verifier).
- Starseal, Perch and nido (ML-DSA format).
- Reflector and RedStone (prices).
- Circle CCTP.
