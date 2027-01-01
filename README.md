# Lifeboat

**Lifeboat protects people who can be forced to hand over their wallet.**

It's an undo window, not a time machine: a big transfer waits, and while it waits a guardian can stop it. A payment that already went through, such as an instant one within the daily limit, is final.

**[Watch the 3-minute demo video](https://youtu.be/LJv958fR5mw)** · [Live app (testnet)](https://lifeboat-theta.vercel.app) · [Check the 25 demo claims in your browser](https://lifeboat-theta.vercel.app/proof)

<sub>The video was recorded on Dec 26 with the v0.3.0 build: its proof page shows 24 checks and an XLM rescue. The live proof page now checks 25 claims against the v0.3.2 contracts.</sub>

A robber forces Mum to open her wallet. This is the whole flow, and every step runs on Stellar testnet. The recorded run (`demo:e2e`) plays these as separate scenes in a different order: the veto stops a phone thief's transfer first, then the duress scene runs the decoy and the freeze, then the rescue.

1. **Duress PIN.** She types her second PIN, the one she gives a robber.
2. **Decoy.** It opens a real, funded decoy wallet that looks identical and really pays.
3. **Silent freeze.** In the same tap, the phone sends a freeze signed by its freeze-only key, and her guardian is alerted. Online, it's confirmed on-chain in seconds; offline, the phone keeps retrying until the chain says frozen. Once frozen, nothing can leave except a rescue.
4. **Guardian veto.** Big transfers wait. Her son in London, her guardian, vetoes the pending transfer with an ML-DSA-65 signature.
5. **Rescue goes only to your own vault.** He moves her XLM and USDC (the assets the app lists; the contract rescues any token named in the call) to the vault she committed at setup. A guardian can never choose where your money goes ([one exception](#what-lifeboat-guarantees): owner recovery). Check it: [a v0.3.1 vault made by onboarding on the live site](https://stellar.expert/explorer/testnet/contract/CACLYXNDNZVSTGPXYJVJAVNKJL6T5RBHRHWIP7PCCXVT3MOW5GW2YIEZ).

**Who pays:** wallets and remittance apps that pay out USDC to families like Mum's. They add "Protected mode" with about 10 lines of `@lifeboat/sdk` ([example](examples/protected-wallet)) and pay per protected account. Mum is the user; [details](#who-pays-and-why).

**The key claims check themselves:** [/proof](https://lifeboat-theta.vercel.app/proof) verifies 25 claims live in your browser. Everything else Lifeboat does is under [More features](#more-features).

<p align="center">
  <img src="docs/lifeboat.gif" width="720" alt="Lifeboat in 20 seconds: a big transfer waits, the guardian's Copilot explains it, a duress PIN opens a decoy that really pays, and /proof checks every claim on testnet" />
</p>
<p align="center"><sub>Real screens from the live app, captured by <code>web:e2e</code>; rebuild with <code>python3 scripts/make-gif.py</code>.</sub></p>

> ### Check it in 2 minutes
> **The three strongest claims, each one transaction on testnet** (from the Dec 29 `demo:e2e` run; Mum's Lifeboat is [`CBETDKL5…KSQJ`](https://stellar.expert/explorer/testnet/contract/CBETDKL5ALV2VXCIA4EDRIM36MY2NJWGMREM7SNYE53KMHCNTD5MKSQJ)):
>
> | Claim | Contract | Transaction |
> |---|---|---|
> | **Vetoed:** the guardian stopped a forced transfer with an ML-DSA-65 signature, checked on-chain by Protocol 30's post-quantum verifier. No money moved | Mum's Lifeboat [`CBETDKL5…KSQJ`](https://stellar.expert/explorer/testnet/contract/CBETDKL5ALV2VXCIA4EDRIM36MY2NJWGMREM7SNYE53KMHCNTD5MKSQJ) | [`52d1663a…`](https://stellar.expert/explorer/testnet/tx/52d1663a65f01c1a0f9bbbe43c3e0dedd081ab7521b4f2529e74e150c1548148) (4,473,868 CPU instructions) |
> | **Duress:** the decoy really paid the robber, while the freeze-only key silently froze the real Lifeboat | decoy [`CBYC465R…3NWT`](https://stellar.expert/explorer/testnet/contract/CBYC465RI5KFPVUKOHSI4VHOOAKALC33RT2RHQ63W3WKYKXTVCLW3NWT); Mum's Lifeboat | pay [`e2ac7893…`](https://stellar.expert/explorer/testnet/tx/e2ac78939f713d48c157c5ea2fd0f80db928ae35317edbf3a730d56de57c713b), freeze [`0a089167…`](https://stellar.expert/explorer/testnet/tx/0a089167b873dece572c7baef667c8b9b715061d5176c3ea45fb0ab9beeca33c) |
> | **Rescued only to the vault:** every asset the guardian's rescue moved went to Mum's own vault and nowhere else | Mum's Lifeboat → vault [`CAACMK5M…SE7F`](https://stellar.expert/explorer/testnet/contract/CAACMK5MPGPLR3BKOI47REEZWCWPART67MC4IEQFYAV45UQVGOIISE7F) | [`04dba6ea…`](https://stellar.expert/explorer/testnet/tx/04dba6ea1a0306e1a419f375547cecee93c5f3f8cd79206e1f8885e2798f1478) |
>
> The [proof page](https://lifeboat-theta.vercel.app/proof) re-checks all three in your browser: what each transaction called and where every unit of money went.
>
> - **Check the 25 claims yourself, nothing to install:** https://lifeboat-theta.vercel.app/proof
>   - Your browser checks 25 claims directly against the Stellar testnet (RPC and Horizon) and GitHub. Examples: the on-chain code is byte-for-byte the attested release; the rescue paid the vault and nobody else; the factory has no admin function; the vetoed transfer can't be executed; the scam radar accepts a real zero-knowledge proof only for the address it was made for; the page itself can't send data to unlisted servers.
>   - Same checks from a terminal: `bun run proof` (**24/24**, exit code 0; the browser-lock check needs a browser).
> - **Live app (testnet):** https://lifeboat-theta.vercel.app → *Try the 2-minute practice*.
>   - It creates a real Lifeboat on testnet with a passkey, funded with practice XLM.
>   - No wallet or XLM needed.
> - **Run it yourself:** `bun install && bun run demo`. This starts the local app and API against the deployed testnet contracts.
> - **Replay every scene on testnet:** `bun run demo:e2e`. It runs 29 scenes in about 2 minutes and writes the tx hashes to [`deployments/testnet-demo.json`](deployments/testnet-demo.json).
> - **More transactions** (stellar.expert, testnet, from the last `demo:e2e` run):
>   - the three above, plus [early release of urgent rent](https://stellar.expert/explorer/testnet/tx/503009c383ce0e8a08a94c6b00e5a3415d19024e36914f786c89f9f0aba0a9bb)
> - **Factory:** [`CAAZSQYF…LVQQ`](https://stellar.expert/explorer/testnet/contract/CAAZSQYFGEJUH6SD2PSXZDRQJWGBVKBNIJHOLTOZIBGJEVZJKLHWLVQQ). It was deployed from the attested [v0.3.2 release](https://github.com/codemagician1949/lifeboat/releases/tag/v0.3.2); the full table is below.

### Judges' guide

| Criterion | Where to check it (no install unless noted) |
|---|---|
| **Working product (30)** | [/proof](https://lifeboat-theta.vercel.app/proof): 25 claims re-checked live in your browser from testnet and GitHub. [Live app](https://lifeboat-theta.vercel.app) → *Try the 2-minute practice*. Every feature's status, with its test or transaction, is in the [features tables](#features-the-core-loop-first-then-everything-around-it); `web:e2e` passes 27/27 against the live site |
| **Innovation (25)** | [What's new](#whats-new): three guarantees the contract enforces (real funded decoy plus silent freeze, vault-only rescue, early release blocked 24h after any freeze), with tx links: [decoy pays](https://stellar.expert/explorer/testnet/tx/e2ac78939f713d48c157c5ea2fd0f80db928ae35317edbf3a730d56de57c713b), [silent freeze](https://stellar.expert/explorer/testnet/tx/0a089167b873dece572c7baef667c8b9b715061d5176c3ea45fb0ab9beeca33c), [rescue to vault](https://stellar.expert/explorer/testnet/tx/04dba6ea1a0306e1a419f375547cecee93c5f3f8cd79206e1f8885e2798f1478) |
| **Market fit (25)** | [Who pays, and why](#who-pays-and-why): cited remittance figures, measured cost to serve, the first buyer. Honest traction: [/stats](https://lifeboat-theta.vercel.app/stats) splits outside users from ours |
| **Code quality (20)** | [Threat model](docs/THREAT-MODEL.md): 63 attacks, each with the test that stops it. [Tests and costs](#tests-and-costs): Rust unit, property, fuzz and Kani; 124 TS tests; reproducible, attested contract builds. [AGENTS.md](AGENTS.md): every command with its expected output |

---

## What's new

Spending limits, timelocks and guardians are old ideas: Argent shipped them on Ethereum in 2019. Lifeboat builds on them and adds three guarantees, all enforced by the contract rather than by an app or an AI.

1. **A duress PIN with a believable decoy.**
   - Under threat, the PIN opens a *real*, funded second account. It looks identical and really pays.
   - In the same tap, the phone signs `freeze()` with a freeze-only key and sends it (retried until confirmed if the network is down).
   - The robber sees a normal wallet. Once the freeze lands, the real money can't move; before that, only the instant cap can.
   - The contract never knows about "duress". It's purely a choice of which account the app opens.
2. **Rescue that can only go to your own vault.**
   - A guardian can veto, freeze, rescue or release, but **never choose a destination or an amount**.
   - Rescue pays only the vault committed at setup.
   - The vault itself needs two keys: an offline recovery key plus the owner's passkey.
3. **Guardian powers that hold up under pressure.**
   - "Approve it now, it's urgent" is exactly what a robber or scammer forces, so early release is **blocked for 24 hours after any freeze or unfreeze**, and above $1,000 it **needs two guardians**.
   - Loosening any rule waits 48 hours and can be vetoed; tightening is instant.

Guardian keys are **ML-DSA-65** (Protocol 30, CAP-87): a guardian vetoes, freezes, rescues to the vault, and co-signs any code upgrade. The vault's offline recovery key is ML-DSA-65 too, but it does none of that: it is one of the two keys that open the vault (with the owner's passkey). Rescue is the most powerful path, so it uses the signature that's hardest to forge. The rest is conventional: the owner's passkey is P-256 (it proposes rule changes, which wait 48h and any ML-DSA guardian can veto), the freeze-only key is Ed25519 (it can only freeze), and every Stellar transaction is still Ed25519-signed.

### How it compares (checked Dec 17, 2026)

- **Stellar wallets today** (Freighter, LOBSTR, xBull): no undo window, no guardian veto, no duress mode.
- **Building blocks:** OpenZeppelin's Stellar smart accounts ship spending-limit policies, and the Smart Account Kit ships passkeys. Lifeboat uses OpenZeppelin's passkey verifier and builds its rules on top.
- **Guardian-recovery smart wallets** on Stellar (several community and hackathon projects): recovery, timelocks and limits, the Argent pattern. None of them has a decoy or vault-only rescue.
- **Duress wallets elsewhere** (Edge, BlueWallet, Coldcard): a duress PIN or a hidden wallet, but no on-chain freeze, guardian or rescue behind it.

The design choice that matters most: some duress designs give a "vault" or recovery key an **instant withdrawal to any address**. Whoever steals or forces that one key gets everything, at once, wherever they like. **In Lifeboat no single key can do that:**
- big owner transfers wait and can be vetoed;
- a guardian's rescue pays only the vault committed at setup;
- changing the vault waits 48h, and a guardian can veto it;
- the vault pays instantly to any address only with **your own two keys**: the offline Recovery Kit plus your passkey. The kit plus a guardian can pay only your own Lifeboat (v0.3.1, `kit_and_guardian_pay_only_the_linked_lifeboat`). So a home invasion that finds the phone *and* the kit can empty the vault. Keep the kit away from home, or with someone you trust.

An empty decoy looks fake, so the owner can turn on "Make the decoy look lived-in": the keeper gives it small, normal-looking top-ups and spends over time. It's off by default, and a new decoy's history starts with just its first deposit.

### Already have a Stellar wallet?

**Move it in** (home screen → *Move in*). Connect Freighter, or paste a testnet wallet's secret key or 12/24-word phrase (SEP-5). The key signs in the page and is never saved or sent. One transfer per asset then moves your XLM and USDC into the Lifeboat; the old account keeps Stellar's minimum reserve.

An ordinary Stellar account can't be protected in place, because its key can always move its money. Once the money is in the Lifeboat, a leaked old phrase can't touch it. Proven live by `bun run migrate:e2e` and `web:e2e`.

**What we keep: nothing, and you can check it.**
- **Browser lock.** The page carries a Content-Security-Policy that lists the only servers it may contact: Stellar testnet, Lifeboat's API, the test anchor, GitHub (for /proof), and the CCTP and Semaphore endpoints. Your browser refuses everything else. See it with *View source* on any page, and on [/proof](https://lifeboat-theta.vercel.app/proof), where your own browser tries to reach an unlisted server and reports that it was refused.
- **Checked on every test run.** `web:e2e` moves a wallet in with a 12-word phrase while recording every request the page sends. It fails if the phrase or the key appears in any URL, body or header (raw, URL-encoded, hex or base64), or anywhere in localStorage, sessionStorage or IndexedDB. It also fails if the page contacts any server that isn't on the list.
- **Honest limit.** A policy can't stop a page from navigating away with data in the address, and it can't protect you from a future malicious version of the page. The guarantee for a real wallet is Freighter, where the key never enters this page at all. That's why the key path is for test wallets only.
- **Post-quantum, before and after.** Moving out of an ordinary account is signed with its Ed25519 key, because that's the only signature Stellar accepts there. What changes is where the money ends up. Before, one key could move all of it in seconds. After, big sends wait for a guardian, and the guardian key that can rescue it is ML-DSA-65.

## The problem

In Lagos, "one chance" is a bus that isn't a bus. Once you're inside, they take your phone, unlock it, and make you send everything. (In Aug 2025 Lagos police arrested one such gang's leader, wanted for several violent robberies: [police statement](https://x.com/LagosPoliceNG/status/1957454139299893546).) Crypto makes it worse: it has no undo button, and a transfer is final in five seconds. Lifeboat adds one.

Remittance families are the most exposed:
- A son in London sends dollars home, and his mother receives USDC on a phone.
- That phone can be snatched, SIM-swapped, or used under force.
- Scam calls ("send it now, it's urgent") work the same way.

Lifeboat gives that money three things: a pause, a person who can say "stop", and a place it can always be rescued to.

## Who pays, and why

**First buyer: a Stellar wallet or remittance app** that pays out USDC to recipients in Nigeria. It adds "Protected mode" with our SDK (about 10 lines) and pays per protected account for the hosted relayer, alerts and Copilot. **The second buyer is the family member abroad who already sends the money.** In our story, Tunde in London pays to protect his mother's wallet in Ibadan and is her guardian. He already pays to send money home; protection is a small add-on to that habit.

**The market** (sources below):
- Nigeria received about **$21.8–22.8 billion** in remittances in 2025 (CBN about $21.8bn; World Bank about $22.8bn), the most in Sub-Saharan Africa (over 35% of the region's flows).
- Sending $200 to Sub-Saharan Africa costs about **8.5%** on average (World Bank Remittance Prices Worldwide, Q3 2025), the most expensive receiving region.
- Nigeria ranked **6th** in Chainalysis's 2025 Global Crypto Adoption Index and **2nd** on its grassroots sub-index, with about **$92bn** received on-chain from July 2024 to June 2025.
- Forced transfers at gunpoint are a documented pattern in Nigeria, not a hypothetical (we found no national statistics, so we cite cases rather than a rate):
  - **Rivers State, May 2026:** police report two groups of officers. One, at unlawful stop-and-searches, abducted victims, forcefully opened their **banking and crypto apps** and extorted millions of naira (three arrested, three at large). A separate five were dismissed and face prosecution over unlawful transfers from victims' **bank and crypto accounts**.
  - **Kano, Dec 2026:** armed men invade a home in Gwazaye Quarters and force the occupant to transfer ₦1.9m from his bank account (police statement of Dec 24; five suspects arrested, others still sought).

**What it costs us to serve one family** (the fees Horizon recorded for the 19 transactions of the Dec 29 testnet demo, at the XLM price the run recorded, $0.109; rerun with `bun run fees`):

| Action | Network fee paid by our relayer |
|---|---|
| Create a Lifeboat (passkey-signed, deterministic deploy) | 0.412 XLM (≈ $0.045) |
| Guardian ML-DSA-65 veto | 0.046 XLM (≈ $0.005) |
| Silent freeze | 0.045 XLM (≈ $0.005) |
| Rescue to the vault | 0.020 XLM (≈ $0.002) |
| **The whole demo, all 19 transactions** | **1.887 XLM (≈ $0.21)** |

Fees vary between runs: a transaction that creates new storage (the first spend, a new proposal) pays rent for it, and the network's fee rates move. Earlier runs cost 3.07 XLM (Dec 16, 15 transactions) and 0.85 XLM (Dec 26, 16 transactions).

**Pricing hypothesis, not yet tested with customers:**
- **The SDK is free (MIT).**
- **A guardian plan at about $1.99 a month per protected parent** covers fee sponsorship, alerts and the Copilot.
- At the average remittance cost, $1.99 is about an eighth of the fee on a single $200 transfer ($16.92).

We have no paying users and no partner yet. This section states who we will ask first, not who has agreed.

**Usage:** testnet only so far. 4 Lifeboats on [/stats](https://lifeboat-theta.vercel.app/stats) came from unlabelled browsers (Dec 31; 253 are ours). That label can't tell a real user from a reviewer or one of our own unmarked devices, so we don't count them as users.

Sources:
- [CBN 2025 inflows via Vanguard](https://www.vanguardngr.com/?p=2883411)
- [World Bank figure via IntelPoint](https://intelpoint.co/insights/personal-remittance-inflows-to-nigeria-increased-3-0-year-on-year-from-22-1-billion-in-2024-to-22-8-billion-in-2025/)
- [Remittance cost, Q3 2025](https://www.africanexponent.com/chart-of-the-day-sending-200-home-to-sub-saharan-africa-costs-8-46-percent/)
- [Chainalysis 2025 ranking](https://technext24.com/?p=260019)
- [Nigeria's $92bn on-chain value](https://businessamlive.com/nigeria-tops-sub-saharan-africas-crypto-market-with-92bn-in-value/)
- [Rivers: stop-and-search unit and five dismissed officers, bank and crypto apps (Arise TV)](https://www.arise.tv/police-dismiss-prosecute-five-officers-over-alleged-armed-robbery-kidnapping-other-misconduct/), [also The Will](https://thewillnews.com/police-crack-down-on-rogue-officers-in-rivers-dismiss-five/)
- [Kano forced ₦1.9m transfer (Daily Trust)](https://dailytrust.com/police-arrest-5-suspected-robbers-recover-guns), [also Leadership](https://leadership.ng/kano-police-arrest-five-armed-robbery-suspects-recover-guns-n1-9m/), [The Sun](https://thesun.ng/kano-police-nab-five-armed-robbery-suspects-recover-rifles-vehicle-n1-9m-cash/)

## What Lifeboat guarantees

**A guardian can never choose where your money goes, and big money never moves fast without a human check.**

One exception, stated plainly: **owner recovery.** If you lose every device, a guardian proposes new owner keys. That waits 7 days, your devices show a red banner, and only you can cancel it. If you don't cancel within 7 days, whoever holds the new keys is the owner, and from then on chooses destinations like any owner, within the same caps, delays and guardian vetoes. Any social-recovery wallet has this trade-off. Ours is visible and slow, and a guardian can never shorten it.

Not an exception for guardians, but worth stating: **the vault's own two keys.** The Recovery Kit plus your passkey moves any amount to any address at once, with no delay or veto. Those are your keys, not a guardian's, but a home invasion that finds both can use them, so the kit should live away from your phone. Since v0.3.1 the Recovery Kit plus a guardian pays only your linked Lifeboat, so a guardian holding your kit still can't choose where the money goes. Vaults made before Dec 28 run v0.3.0, where that path pays anywhere.

Money can leave a Lifeboat only in these five ways. No other way exists. A property test throws random mixes of instant spends, queued transfers, executes, cancels, vetoes, early approvals, freezes, unfreezes and rescues at the real contract and checks after every step that each unit of money that left went to the owner's recipient or the vault (`money_only_leaves_to_owner_chosen_destinations`: 10,000 random sequences passed on Dec 26, 500 on every CI push). Scheduled payments and inheritance aren't in those random mixes; their own tests check they pay only the committed recipient or heir (`scheduled_payment_pays_only_the_committed_recipient`, `inheritance_needs_180_days_then_30_more`).

| # | Exit | Who chose the destination |
|---|---|---|
| 1 | **Instant**: within the rolling 24h USD cap (no 24-hour period can exceed it; a separate cap for contacts active ≥ 24h) | The owner, signed |
| 2 | **Queued**: waits 24h, 48h or 72h by size and can be vetoed; guardians can release it early | The owner, signed |
| 3 | **Scheduled**: a recurring payment set up through the 48h vetoable admin path | The owner, committed in advance |
| 4 | **Rescue**: started by a guardian | The vault committed at setup (changing it takes 48h and can be vetoed) |
| 5 | **Inheritance**: after 180 days of inactivity plus a 30-day wait the owner can veto | The heir, committed through the 48h path |

**Tighten instantly, loosen slowly:**
- Lowering limits, removing a contact or freezing applies at once.
- Anything that loosens protection waits 48h, and any guardian can veto it.

## Features: the core loop first, then everything around it

Status labels:
- **Live**: runs on testnet, checked by the named test or by [/proof](https://lifeboat-theta.vercel.app/proof).
- **Built**: code and unit tests, not yet run end to end on testnet.
- **Needs config**: works once a token is set.
- **Simulated**: a stand-in, stated as such.

### Core: the loop we built Lifeboat for

| Feature | Status |
|---|---|
| **A big send waits** (24h / 48h / 72h by size); the owner sees a countdown and can cancel | Live: `demo:e2e`, `web:e2e` |
| **Guardian veto** signed with ML-DSA-65 | Live: [/proof](https://lifeboat-theta.vercel.app/proof) (veto tx, no money moved), `web:e2e` |
| **Rescue, only to the owner's vault** | Live: /proof (every unit went to the vault, nothing elsewhere) |
| **Duress PIN**: opens a real decoy that really pays, and in the same tap sends a freeze signed by the freeze-only key (confirmed on-chain in seconds; retried until confirmed if offline) | Live: /proof (decoy paid the robber; freeze tx), `web:e2e` |

### Key supporting features

| Feature | Status |
|---|---|
| Instant small sends within a rolling 24h USD cap, priced by a Reflector + RedStone median | Live: /proof (instant $5 coffee) |
| Tighten instantly, loosen slowly: limits, contacts, guardians, vault, heir and upgrades wait 48h and can be vetoed | Live: `demo:e2e`; Rust tests |
| Guardian early release (blocked 24h after a freeze or unfreeze; 2 guardians above $1,000) | Live: /proof (paid the landlord only), `demo:e2e` |
| Two-key vault (offline recovery key + passkey) | Live: /proof (vault paid back to the Lifeboat) |
| Passkey owner (WebAuthn, OpenZeppelin's verifier) | Live: `web:e2e` with a WebAuthn authenticator |
| Lost-phone recovery: guardian-signed, 7-day wait the old phone can cancel | Live: `recovery:e2e` 8/8, `web:e2e`; the 7-day wait itself is covered by Rust tests |
| Factory with no authority; front-running-proof deploy | Live: /proof (factory interface); Rust test |
| Verified build: on-chain code = attested release | Live: /proof (6 contracts) |
| "Protected mode" for any Stellar wallet (`@lifeboat/sdk`) | Live: `example:protected` |
| Parent mode (big text; Send / Receive / Help), 5 languages | Live: `web:e2e` (Yorùbá). Translated: the home, send, PIN and Parent-mode screens (42 strings) and the Copilot's explanations; the rest of the app (settings, guardian tools, proof) is English. Non-English text reviewed by native speakers (Dec 25), except the two newest home lines about guardians (Dec 30), which show in English for now |
| Practice drills (robbery, phone theft) | Live: `web:e2e` |

## More features

None of these is the main flow. They're here, with the same status labels, so you can check them.

A helper, not the innovation: when a transfer is queued, the guardian sees the **Guardian Copilot**, a 0–100 risk score with reasons and a recommended action in English, Nigerian Pidgin, Yorùbá, Hausa or Igbo. Its rules engine works with no AI key (an LLM only rewords it), and it advises only. AI agents can use Lifeboat through MCP, but only to read and to request transfers, which then wait like any other: an agent can't move money or change a rule.

**Every veto protects everyone, and you don't have to say who was targeted.** A guardian can report a scammer to the shared scam radar *anonymously*: a Semaphore zero-knowledge proof, made on the guardian's phone and verified on-chain with Soroban's BN254 host functions (added in Protocol 25, "X-Ray"), says "a guardian of an established Lifeboat reports this address" without saying which one.

| Feature | Status |
|---|---|
| Guardian Copilot explains each held transfer: risk 0–100, reasons, a recommended action, in 5 languages | Live: `web:e2e` (guardian reads the Copilot, then vetoes), `services:e2e` |
| Naira cash-out and top-up (SEP-45 sign-in + SEP-24), big cash-outs wait | Live on SDF's test anchor: `anchor:e2e` 6/6, `web:e2e`. Simulated: the test anchor stands in for a Nigerian anchor |
| Exchange deposits to a muxed `W…` address | Live: `deposit:e2e` |
| Move an existing Stellar wallet in (Freighter, or a secret key / SEP-5 phrase signed in the page) | Live: `migrate:e2e` ([sweep tx](https://stellar.expert/explorer/testnet/tx/c74a6b6d6893930de410193c0863b410269d527f3e550ff62830d8f967e593bf)), `web:e2e` (key path). The Freighter path is built on `@stellar/freighter-api` but not yet clicked through with the real extension |
| Shared scam radar (advisory, weighted, appeals) | Live: `services:e2e`; Rust tests |
| **Anonymous scam reports**: Semaphore v4 zero-knowledge proofs (Groth16 on BN254), group kept on-chain | **Proof verification live on testnet**: `zk:live` ([a real proof checked on-chain](https://stellar.expert/explorer/testnet/tx/89e102006aacca55979fcc85ff39abfd2e573e8830e64cca0267bd12092e2969), 32,681,227 CPU instructions), `zk:browser` (proof made in Chrome in ~4 s, accepted by the testnet radar), and /proof re-checks it. 11 Rust tests with real proofs. **Run live end to end (Dec 24):** `bun run zk:report -- --send` 8/8: the guardian [joined](https://stellar.expert/explorer/testnet/tx/8202f1afc701c272b727d59b96c1369324ecd9359e2a0abf483f0cf8dd2b490f) the group with its ML-DSA signature (Lifeboat 7+ days old, $50+), then [reported a test address anonymously](https://stellar.expert/explorer/testnet/tx/ba85e5fa58a392c3c4309d46b6e15644b3cd02cc86a8b9a1ecb16e4e7b9f2a3e) with a zero-knowledge proof (32,982,855 CPU instructions); the count went 0 → 1 and a second report by the same member was refused. Receipt: `deployments/testnet-zk-report.json`. That run used the previous radar (`CDOO3LIR…TOX5`, scam-radar code unchanged since); the Dec 29 v0.3.2 radar's group starts empty, and joining it needs a Lifeboat from the current factory at least 7 days old, so the earliest live join there is Jan 5, 2027. The guardian app's Join / Report buttons call the same contract functions but weren't clicked live |
| MCP server for agents (read tools; writes only queue or propose) | Live: `mcp:e2e` 8/8 |
| Air-gapped guardian signing over multi-part QR (CLI) | Live: `airgap:e2e` |
| Keeper: TTL extension, opt-in auto-execute | Live: `services:e2e` |
| Web Push alerts | Live: `services:e2e` (subscription; delivery depends on the browser) |
| Telegram alerts and `/freeze` from the bot ([@UseLifeBoat_bot](https://t.me/UseLifeBoat_bot)) | **Live, delivered to a real chat** (2026-12-28): a $15 transfer queued on a test Lifeboat ([tx](https://stellar.expert/explorer/testnet/tx/6fc4e22363217d8af75a094dc925657485268f3bbcf1216a75b60f9218156dd5)) reached Telegram within a minute, with the Copilot line and an "Open guardian app" button ([screenshot](docs/screenshots/telegram-alert.png)). Connect from the app: Rules → Alerts on every device → tap the bot link. Watching only sends alerts: since v0.3.2 a chat can `/freeze` only after the owner links it with a one-time code from the app. WhatsApp: unit-tested, no token |
| Scheduled payments; inheritance switch (180 days, then a 30-day vetoable wait) | Built: Rust tests with ledger-time jumps; can't run in real time on testnet |
| Deposit USDC from another chain (Circle CCTP V2) | **Live from Ethereum Sepolia**: `cctp:e2e` PASS and /proof. [Burn](https://sepolia.etherscan.io/tx/0x3e7019904719b60a3b64a2f656d4f8f93e5eb623927e420f18b7b97f54e23647), [mint into the Lifeboat](https://stellar.expert/explorer/testnet/tx/c0e3f8a132d595be7f5e6498b29544db436765d3655485c038393ff140697e95): 1 USDC sent, 0.9999 arrived after Circle's fee. The Base Sepolia route uses the same code but hasn't been run live |
| Live USD→NGN display rate | Live: `web:e2e`; display only |
| Public stats page | Live: [/stats](https://lifeboat-theta.vercel.app/stats) (testnet numbers) |
| Kani proofs of the policy math | All 35 harnesses verified, in CI, including the rolling cap (one harness per hour slot) |

## How to run

You need [Bun](https://bun.sh) ≥ 1.4. The contracts also need Rust 1.91+ (target `wasm32v1-none`) and `stellar-cli` 30.

```bash
git clone --depth 1 https://github.com/codemagician1949/lifeboat.git && cd lifeboat   # --depth 1: skips old screenshot versions (~85 MB instead of ~450 MB)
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
| `bun run proof` | 24 claims checked against testnet + GitHub only: release hashes, factory interface, every key demo tx (function called, where money went), live state (including the vault keeping time by its account), a live zero-knowledge proof check, the CCTP deposit, CI | **24/24** |
| `cargo test --workspace` | contracts, property tests, shared vectors | **160 passed** |
| `bun test` | SDK payload vs contract (shared vectors), QR, recovery codes, CCTP, relayer rules, alerts, MCP, Copilot eval, FX median, proof judge, Move in (SEP-5), stats source split | **117 passed** |
| `bun run demo:e2e` | the whole demo story on testnet | **29/29 scenes** in 128 s |
| `bun run recovery:e2e` | lost phone: guardian-signed recovery, online and air-gapped; the vault's kit + guardian path pays only the linked Lifeboat | **8/8** |
| `bun run anchor:e2e` | SEP-45 sign-in with the passkey, SEP-24 cash-out (small instant, big waits) and top-up | **6/6** |
| `bun run airgap:e2e` | guardian veto signed offline, carried by multi-part QR | PASS |
| `bun run deposit:e2e` | exchange deposit to a muxed `W…` address credits the Lifeboat | PASS |
| `bun run example:protected` | "Protected mode" added to an ordinary wallet | PASS |
| `API_URL=… bun run services:e2e` | relayer, indexer, alerts, keeper, Copilot, scam radar, push | **22/22** against the live API |
| `API_URL=… bun run mcp:e2e` | MCP server: read tools; writes can only queue or propose | **8/8** against the live API |
| `bun run web:concurrent` | two signups pressing "Create" at the same moment against the live site (both must reach the Recovery Kit; the sponsor key's transactions go out one at a time) | **2/2** live, Jan 1 (57 s and 61 s) |
| `bun run web:e2e` | real Chrome with a virtual WebAuthn passkey, from onboarding to duress, plus the live naira rate and /proof | **27/27** against the live Vercel + Railway deployment (Dec 26; includes the vault link made at onboarding, Move in, "kept nothing", the browser lock and the /stats split) |
| `cargo kani -p policy-proofs -j 4 --output-format terse` | formal proofs of the policy math | **35/35** harnesses verified (~10 min on 5 threads) |
| `bun run zk:live` | real Semaphore proofs sent to the testnet radar's `verify_anon` (right address accepted, other address refused) | **4/4** |
| `bun run zk:browser` (with `bun run web` running) | Chrome makes an anonymous-report proof; the testnet radar verifies it | PASS |
| `bun run zk:fixture` | regenerates the embedded Semaphore verification keys and the Rust test proofs (runs under Node; snarkjs hangs under Bun) | writes 2 files |

**Environment variables** (all optional; see `.env.example`):
- API: `RELAYER_SECRET` (testnet fee-payer), `ANTHROPIC_API_KEY` (Copilot wording via Claude), `COPILOT_MODEL` (default `claude-sonnet-5-5`), `TELEGRAM_BOT_TOKEN`, `TELEGRAM_BOT_NAME`, `WHATSAPP_TOKEN`, `WHATSAPP_PHONE_ID`, `WHATSAPP_APP_SECRET`, `WHATSAPP_VERIFY_TOKEN`, `VAPID_*`, `COPILOT_AUTOFREEZE_AT`, `APP_URL`, `CORS_ORIGIN`, `INDEXER_DB`, `PORT`.
- API: `NGN_PER_USD` (naira display fallback if both live FX sources are unreachable).
- Web: `VITE_API_URL`, `VITE_NGN_PER_USD` (fallback until the live rate loads).

## Live deployment

| | URL |
|---|---|
| Web app (Vercel) | https://lifeboat-theta.vercel.app |
| API (Railway: relayer, indexer, alerts, keeper, Copilot, MCP) | https://api-production-49a0475c.up.railway.app/health |
| Public stats (testnet) | https://lifeboat-theta.vercel.app/stats |
| Proof: 25 claims, checked live from your browser | https://lifeboat-theta.vercel.app/proof |

## Testnet contracts

Every contract was deployed from the attested [v0.3.2](https://github.com/codemagician1949/lifeboat/releases/tag/v0.3.2) release files (Dec 29: the fixes from the [outside review](#threat-model-summary)). Each on-chain Wasm hash equals its release's `SHA256SUMS`; /proof checks this. New Lifeboats and vaults made from Dec 29 run the same v0.3.2 code. Earlier releases: [v0.3.1](https://github.com/codemagician1949/lifeboat/releases/tag/v0.3.1) (vault: Recovery Kit + guardian pays only the linked Lifeboat; unchanged in v0.3.2), [v0.3.0](https://github.com/codemagician1949/lifeboat/releases/tag/v0.3.0) and older; accounts made from them keep running their code.

| Contract | ID |
|---|---|
| `lifeboat-factory` | [`CAAZSQYFGEJUH6SD2PSXZDRQJWGBVKBNIJHOLTOZIBGJEVZJKLHWLVQQ`](https://stellar.expert/explorer/testnet/contract/CAAZSQYFGEJUH6SD2PSXZDRQJWGBVKBNIJHOLTOZIBGJEVZJKLHWLVQQ) |
| `price-guard` (Reflector + RedStone median) | [`CCYEL5IEJXRRRHW5T3OJ62ADXPLRA2QBNJO2EIOVAN3W5TLNMW4SCZKQ`](https://stellar.expert/explorer/testnet/contract/CCYEL5IEJXRRRHW5T3OJ62ADXPLRA2QBNJO2EIOVAN3W5TLNMW4SCZKQ) |
| `scam-radar` (advisory; named and anonymous reports) | [`CAOGLKY6DVC4E4D4VZ54IGE4KTY7VH5Z73AYRHLIIO7IUYEKHQP4TNVI`](https://stellar.expert/explorer/testnet/contract/CAOGLKY6DVC4E4D4VZ54IGE4KTY7VH5Z73AYRHLIIO7IUYEKHQP4TNVI) |
| `lifeboat-vault` (demo) | [`CAACMK5MPGPLR3BKOI47REEZWCWPART67MC4IEQFYAV45UQVGOIISE7F`](https://stellar.expert/explorer/testnet/contract/CAACMK5MPGPLR3BKOI47REEZWCWPART67MC4IEQFYAV45UQVGOIISE7F) |
| **Mum's Lifeboat in the recorded Dec 29 demo** (`demo:e2e`; every demo tx and /proof use this one; the demo vault is linked to it) | [`CBETDKL5ALV2VXCIA4EDRIM36MY2NJWGMREM7SNYE53KMHCNTD5MKSQJ`](https://stellar.expert/explorer/testnet/contract/CBETDKL5ALV2VXCIA4EDRIM36MY2NJWGMREM7SNYE53KMHCNTD5MKSQJ) |
| `lifeboat-account` made by the deploy script (a second account on the same v0.3.2 Wasm; the live API's `/config` reports it) | [`CBJPK2WCE6EC6BZYUDWFR3PQJHAQT3CXYQBZLTT3I3H775KEYAB7M6NY`](https://stellar.expert/explorer/testnet/contract/CBJPK2WCE6EC6BZYUDWFR3PQJHAQT3CXYQBZLTT3I3H775KEYAB7M6NY) |
| decoy account (same Wasm, decoy config) | [`CBYC465RI5KFPVUKOHSI4VHOOAKALC33RT2RHQ63W3WKYKXTVCLW3NWT`](https://stellar.expert/explorer/testnet/contract/CBYC465RI5KFPVUKOHSI4VHOOAKALC33RT2RHQ63W3WKYKXTVCLW3NWT) |

More records:
- Wasm hashes, deploy transactions and the Stellar Registry entries are in [`deployments/testnet.json`](deployments/testnet.json).
- Every scene of the last demo run, with its tx hash, is in [`deployments/testnet-demo.json`](deployments/testnet-demo.json).

**Check the build yourself:**
```bash
gh release download v0.3.2 -R codemagician1949/lifeboat
gh attestation verify lifeboat-account_v0.3.2.wasm -R codemagician1949/lifeboat
stellar contract fetch --id CBJPK2WCE6EC6BZYUDWFR3PQJHAQT3CXYQBZLTT3I3H775KEYAB7M6NY --network testnet | shasum -a 256   # b35929e7… = the lifeboat-account line in SHA256SUMS
stellar contract fetch --id CBETDKL5ALV2VXCIA4EDRIM36MY2NJWGMREM7SNYE53KMHCNTD5MKSQJ --network testnet | shasum -a 256   # the demo account: same b35929e7…
```

## Architecture

```mermaid
flowchart LR
  subgraph Phone["Owner phone (PWA)"]
    PK[passkey P-256] --- FZ[freeze-only key]
    PIN[duress PIN → decoy]
  end
  G["Guardian (PWA / CLI, air-gapped QR)<br/>ML-DSA-65 key"]
  subgraph API["API on Railway (one Bun server, holds no spending keys; at most an opt-in freeze-only key)"]
    R[relayer: pays fees] --- I[indexer → SQLite]
    A[alerts: Web Push and Telegram live · WhatsApp needs a token] --- K[keeper: TTL, opt-in execute]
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
  - `approve` counts the full allowance against the cap, and the spender is recorded so a freeze revokes it.
  - Any other call must be on a delayed allowlist.
  - Contract deploys are rejected.
- **Owner signatures** use OpenZeppelin's WebAuthn verifier unchanged, so passkeys work from Safari, Chrome and Android.
  - The phone unlocks the passkey its own way: Face ID, Touch ID, an Android fingerprint or face unlock, Windows Hello, or just the device passcode. Lifeboat never sees a face or a fingerprint, only a signature.
  - A biometric can't say "I'm being forced": a robber can hold the phone up to your face. That is why duress is a second PIN, not a biometric. Face ID proves it's you; only a PIN can say you're in danger.
- **Guardian signatures** are ML-DSA-65 over `SHA-256("LIFEBOAT-v1" ‖ network ‖ contract ‖ action ‖ params ‖ nonce ‖ expiry)`.
  - Each guardian has its own nonce, and every signature carries an expiry ledger and domain separation.
  - Key binding and the `sig_data` encoding follow the Starseal / Perch / nido format.
- **Factory front-running defence:**
  - salt = hash(owner key ‖ full config), and deploy requires the owner's passkey signature over that config.
  - The app re-reads the deployed config before funding it.
- **The relayer is the transaction source and pays fees.** Users sign only their own auth entries, so the worst a compromised relayer can do is refuse service.

More in [`docs/ARCHITECTURE.md`](docs/ARCHITECTURE.md): flows, storage and archival restore, verified builds. See also [`docs/VERIFY.md`](docs/VERIFY.md) (day-1 checks) and [`docs/VERSIONS.md`](docs/VERSIONS.md) (pinned toolchain and deviations).

## Threat model (summary)

The full table has **63 attacks**, each with the test that proves the defence: [`docs/THREAT-MODEL.md`](docs/THREAT-MODEL.md).

**Outside review (Dec 29).** A reviewer found seven gaps between what we promised and what the code did at the edges: chat `/freeze` trusted anyone watching an account, a freeze didn't stop allowances already given, changes queued before a freeze or recovery could still apply afterwards, the duress freeze wasn't retried, practice-mode key custody was only labelled, keeper opt-in had no login, and the 24h cap was really 23–24h. All seven are fixed in v0.3.2, each with tests (threat-model rows 4, 7 and 57–63).

| Attack | What stops it | Proven by |
|---|---|---|
| Stolen, unlocked phone | instant cap; big transfers wait; guardian veto or freeze | `demo:e2e`, `test.rs` |
| Forced transfer ("one chance") | decoy wallet + silent freeze + rescue to the vault | `demo:e2e`, `web:e2e` duress checks |
| Robber suspects the decoy and forces the everyday PIN | the freeze already went out when the duress PIN was typed; unfreezing needs a guardian (or 72h the guardian can veto) | `freeze_blocks_every_exit_except_rescue`, `owner_alone_unfreezes_after_72h_unless_vetoed` |
| Home invasion finds the phone **and** the paper Recovery Kit | not stopped: your own two keys empty the vault at once (stated above). Keep the kit away from home. A guardian with the kit can pay only your Lifeboat | vault `withdraw_needs_recovery_key_and_owner`, `phone_alone_cannot_withdraw`, `kit_and_guardian_pay_only_the_linked_lifeboat` |
| Many small payments | two rolling USD caps; no 24-hour period, wherever it starts, can exceed one | proptest `rolling_ring_never_exceeds_cap`, `rolling_cap_holds_over_any_exact_24_hours`, Kani `spend_counts_for_a_full_24_hours` |
| Junk token / stale or divergent oracle | an unpriced token counts as +∞ USD; median, freshness and spread checks; a refused price means wait | `price-guard` tests, Kani `delay_tiers_are_monotone_and_bounded` |
| Unlimited `approve`, malicious call | the full allowance counts; default deny; delayed allowlist | `test.rs`, fuzz `check_auth_contexts` |
| An allowance given before the freeze is drawn after it | a freeze sets every allowance the account gave to zero, in the same transaction | `freeze_revokes_allowances_given_before_it`, `demo:e2e` |
| A thief queues a vault swap, then the freeze lands | any freeze or unfreeze voids the owner's pending changes; a recovery voids all older ones | `owner_proposal_made_before_a_freeze_is_void_after_unfreeze`, `recovery_voids_everything_the_old_keys_left_queued`, `demo:e2e` |
| A stranger `/watch`es an address and `/freeze`s it from chat | only chats the owner linked with a one-time code can freeze | `alerts.test.ts` |
| Rogue guardian steals | rescue goes only to the committed vault; there is no spend path | proptest `money_only_leaves_to_owner_chosen_destinations` |
| Rogue guardian "recovers" the account | 7-day wait; the owner cancels from any device; red banner in the app | `recovery_by_guardian_waits_7_days_owner_can_cancel`, `recovery:e2e`, `web:e2e` 15 |
| Thief loosens rules or adds himself as a contact | loosening waits 48h (contacts 24h) and can be vetoed | proptest `admin_changes_never_apply_early_or_after_veto`, Kani `a_tightening_never_loosens_anything` |
| Pressured early approval | blocked for 24h after any freeze or unfreeze; 2 guardians above $1,000; pressure warning | `EarlyApprovalBlocked` scene, `test.rs` |
| Factory backdoor or front-running | the factory keeps no authority; config-bound salt plus the owner's signature | `lifeboat-factory` tests |
| Archived state forgets a freeze | entries are restored intact, never recreated | `archived_state_is_restored_intact_never_reset` |
| Anonymous scam report unmasked, spammed or replayed | zero-knowledge membership proof with a fixed weight; join needs an established Lifeboat; one nullifier per member per address; proofs bound to the target | `a_proof_is_bound_to_its_target_root_and_signals`, `zk:live` |
| Deployed code ≠ published source | the build runs twice and must match byte for byte; attested; on-chain hash = `SHA256SUMS` | `release-contracts.yml`, `gh attestation verify` |

### What if the robber knows about the duress PIN?

A duress PIN on its own doesn't beat a robber who knows the trick: they can say "now give me the other one", and nothing on screen proves there isn't one. So Lifeboat doesn't rely on the robber not knowing. It relies on **no PIN on the phone being able to move much money quickly**:

- **The everyday PIN only reaches the instant limit.** That's $10, $25 or $50 a day, chosen at setup, plus a higher cap to contacts added at least 24 hours earlier. Anything bigger waits 24h, 48h or 72h, alerts the guardian and the owner's other devices, and can be vetoed. A robbery takes minutes, not days.
- **If the duress PIN went first, the real wallet is frozen once that freeze confirms on Stellar** (seconds when the phone is online; retried until confirmed if not). Until it confirms, only the instant cap can leave. If the robber then forces out the everyday PIN, a frozen wallet only lets money go one way: a rescue to the vault. Unfreezing needs a guardian, or 72 hours the guardian can veto. Guardian early release is blocked for 24 hours after any freeze or unfreeze, so "call your son and make him approve it" fails too.
- **"Raise the limit" waits as well.** Loosening any rule waits 48 hours and can be vetoed. Only tightening is instant.
- **Savings belong in the vault, which no PIN can open.** Spending from the vault needs the offline Recovery Kit plus the passkey. "Nothing on this phone can move more than today's limit" is simply true.

The more people know this, the better it works. Shops use time-lock safes for the same reason: robbers who know the staff can't open the safe don't try.

Limits we know about:

- **Every Lifeboat has a duress PIN today**, because the app asks for one at setup. A robber can therefore assume a second PIN exists. Making it optional (so no robber can be sure) is not built.
- **Lifeboat protects money, not people.** A robber who gets little may get angrier. The advice stays the same: hand over the decoy, and don't resist.

## Tests and costs

| Layer | Result |
|---|---|
| Rust unit + property tests (account 77, scam-radar 24, price-guard 14, vault 21, common 9, factory 5, vectors 1, plus the 9 policy tests run again by `policy-proofs`) | **160 passed** |
| Property tests (proptest) | 3 invariants: owner-chosen exits only, per-bucket caps, admin delays and vetoes. **10,000 random cases each passed** (Dec 26, 860 s: `LIFEBOAT_PROPTEST_CASES=10000 cargo test -p lifeboat-account --release test_props`); CI runs 500 each on every push, plain `cargo test` 48 |
| Fuzz targets (`cargo fuzz`) | `check_auth_contexts`, `check_auth_signature` |
| Kani proofs (`contracts/policy-proofs`, on the same `policy.rs` the contract compiles) | 35 of 35 harnesses verified. The rolling cap: for every ring the contract can hold, a spend that succeeds keeps the 24h total ≤ cap, adds exactly the amount and touches only the current hour's bucket; a refused spend changes nothing (one harness per hour slot at a fixed time, amounts up to 255 units, caps up to 65,535), and a spend stays counted for a full 24 hours, so no exact 24-hour period can exceed the cap. Also: negative amounts, window total, tiers, early-release guardian count, tightening, delays, overflow. [Details](docs/THREAT-MODEL.md#formal-checks-kani) |
| TypeScript (`bun test`) | **124 passed** in 18 files |
| Testnet e2e | demo 29/29 · recovery 8/8 · services 22/22 · MCP 8/8 · browser 27/27 · zk 4/4 (Dec 29, v0.3.2) · anchor 6/6 · air-gap, deposit, CCTP and protected-mode PASS |
| UX and accessibility | `bun run ux:audit`: 24 screens at 320–1440 px (no sideways scroll, no clipped text, touch targets ≥ 24 px, axe-core WCAG 2.2 AA, keyboard focus, Parent mode at 200% text, slow and offline network): 55 passed, 0 failed, 5 translation warnings. Details and what still needs real phones: [FINAL-REVIEW.md](FINAL-REVIEW.md) |
| Guardian ML-DSA-65 veto, measured on testnet | **4,473,868** CPU instructions (the network limit is 100,000,000) |
| Instant $5 XLM transfer: `__check_auth` with a WebAuthn (passkey-format) signature plus the oracle median | 7,937,372 CPU instructions |
| Anonymous scam report: Groth16 verification of a Semaphore proof (4 public inputs, BN254 pairing), measured on testnet | **32,681,227** CPU instructions ([tx](https://stellar.expert/explorer/testnet/tx/89e102006aacca55979fcc85ff39abfd2e573e8830e64cca0267bd12092e2969)). In Rust tests the whole `report_anon` is 30.8M and `join` (Poseidon tree insert + ML-DSA) is 6.2M |

**Copilot eval:** 13 hand-written synthetic cases: robbery, phone theft, rent, a salary split, a normal large payment, and others.
- The rules engine gets 100% precision and 100% recall on "should the guardian veto?".
- The cases are synthetic, small and written by us. Treat the number as a regression check, not as evidence of real-world accuracy.

## What's not done, partial or mocked (honest)

Full detail is in [`docs/STATUS.md`](docs/STATUS.md).

**Partial:**
- **CCTP deposits were run live from Ethereum Sepolia only.** Base Sepolia uses the same code but hasn't been run end to end. Each live run spends test USDC from a key we fund by hand, so `cctp:e2e` skips when that key runs dry.
- **The naira ramp uses the SDF SEP-24 test anchor**, not a Nigerian anchor. Cash-out works, and big cash-outs wait.
  - The test anchor marks a withdrawal as an error when the payment arrives inside a contract call (`execute` or `guardian_approve`), even though the money arrives.
  - That bookkeeping problem is on the anchor's side.
- **Alerts:** the Telegram bot runs on the live API and a real alert has been delivered to a real chat ([screenshot](docs/screenshots/telegram-alert.png), [tx](https://stellar.expert/explorer/testnet/tx/6fc4e22363217d8af75a094dc925657485268f3bbcf1216a75b60f9218156dd5)). `/freeze` from the chat (only from a chat the owner linked with a one-time code, since v0.3.2) is unit-tested but hasn't been used live from a real chat. WhatsApp is unit-tested with no token. Web Push is live.
- **The PRF path for encrypting the guardian key** isn't covered by automated tests, because Chrome's virtual authenticator has no PRF. The passphrase path is tested.
- **A recovered phone re-arms duress in 48h:** it can make a new decoy and duress PIN at once, but its new freeze-only key waits the 48h vetoable path. Until then the duress PIN opens the decoy without freezing the real wallet, and the app says so.
- **Stellar Registry:** published under `unverified/`. The verified namespace needs the registry manager's signature.
- **stellar.expert:** the release workflow submits every hash to stellar.expert's validation API, which answered `{"ok":1}`. We haven't seen a "verified" badge on the testnet pages, so we don't claim one.
- **Practice mode keeps every role on one device,** so one person can play both sides. The separate-device guardian flow (`/join`) is real and tested. "Leave practice mode" (Settings) is enforced in code: it needs a guardian on another phone and the Recovery Kit typed in, then removes the practice guardian on-chain and deletes its key and the recovery key from the phone. Its rules are unit-tested; it isn't run on testnet by a script yet.
- **The duress freeze is retried until confirmed.** If the phone is offline when the duress PIN is typed, the request is kept and retried until the chain says frozen (also on reconnect and app start). Until it lands, the real wallet still has only its instant cap.

**Mocked:**
- **Naira amounts are for display only.** The rate is live: the API's `GET /fx` takes the median of two public USD/NGN sources (open.er-api.com and the jsDelivr currency-api), refreshed hourly. The home screen shows it as "$1 = ₦…". Reflector's testnet FX oracle has no NGN feed, so we can't read the rate on-chain yet. Caps and delays never use this number; they're priced in USD on-chain.
- Practice money is testnet XLM.
- The test recipients (Bob, Landlord, the robber) are fixed testnet addresses.

**Not done:**
- **Mainnet:** not deployed. It needs the owner's explicit approval.
- **Outside users:** none we can confirm. 4 Lifeboats on [/stats](https://lifeboat-theta.vercel.app/stats) came from unlabelled browsers (Dec 31; 253 are ours). That label can't tell a real user from a reviewer or one of our own unmarked devices, so we don't count them as users.
- **Real-user quotes:** none yet. We'll add them only once real people have tried it and agreed to be quoted ([interview script](docs/USER-INTERVIEWS.md)).

**Honest limits of the design:**
- Network transaction signatures are still Ed25519, so this doesn't make Stellar itself post-quantum.
- Queued transfers are visible on-chain.
- Urgent big payments need a contact or a guardian's approval.
- Duress mode protects money, not people. Hand over the decoy; don't resist.
- **The v0.3.2 rules apply to Lifeboats deployed from v0.3.2 on** (freeze revokes allowances; a freeze, unfreeze or recovery voids older pending changes; the exact 24-hour cap). Older accounts keep their rules unless the owner upgrades them (48h, a guardian's ML-DSA approval, vetoable). Transfers queued before a freeze are not voided: guardians veto them.
  - **Versions in circulation (testnet):** accounts made by the earlier factories (v0.1.0 to v0.3.0, before Dec 29) and by the v0.3.2 factory (Dec 29 on). v0.3.1 changed only the vault. Almost every account so far is ours; /stats shows 4 from unlabelled browsers, which may be reviewers.
  - **What an older account lacks:** the three v0.3.2 rules above. It still has everything else in this README (waits, veto, freeze, vault-only rescue, the 48h rule-change path).
  - **How to tell which one you have:** open the account on stellar.expert, read its Wasm hash, and compare it with `SHA256SUMS` in each release; `bun run proof` does exactly this for the demo accounts. In the app, Settings shows your account's contract version (read-only, from its on-chain Wasm hash).
  - **Upgrading** an older account is the vetoable 48h upgrade path, co-signed by a guardian's ML-DSA key. The app has no upgrade button yet, so in practice a new account is the way to get v0.3.2.
- **Owner recovery is the one way a guardian can end up choosing destinations.** A guardian's recovery proposal waits 7 days and only the owner can cancel it, so an owner who can't respond for 7 days (in hospital, say) loses control to whoever holds the proposed keys. Other guardians can't veto a recovery today; we chose that so a rogue second guardian can't block a real owner who lost every phone. A recovery doesn't unfreeze a frozen account. Letting a second guardian veto, or making the wait longer, is a contract change we haven't made.
- **The vault's owner key is fixed at setup.** An owner recovery changes the account's keys, not the vault's. So the app sets every new vault up to open with **the Recovery Kit plus one guardian** as well as the Recovery Kit plus your passkey: if the robber kept the phone and the passkey wasn't synced, the kit and your guardian can still empty the vault into your Lifeboat, and since v0.3.1 that is the only place this path can pay (tested on testnet: `recovery:e2e` step 7 also checks that kit + guardian paying anyone else is refused). A guardian alone can never open it. Vaults made before Dec 25 don't have that path, and the shared demo vault (redeployed Dec 29 on v0.3.2) doesn't turn it on. To check v0.3.1 on-chain: a vault made by onboarding on the live site, [`CACLYXND…YIEZ`](https://stellar.expert/explorer/testnet/contract/CACLYXNDNZVSTGPXYJVJAVNKJL6T5RBHRHWIP7PCCXVT3MOW5GW2YIEZ) ([deploy tx](https://stellar.expert/explorer/testnet/tx/84a68c14862ef89c3f69bba7a7cd0105057c1e3820c56e471ddf0e43cc7fd1e5)), runs code hashing to `4666c40d…`, the v0.3.1 release. The step-7 refusal of kit + guardian paying a stranger ([that check](https://github.com/codemagician1949/lifeboat/blob/1f0daed/scripts/recovery-e2e.ts#L134)) fails in simulation, so it was never submitted and has no transaction hash. Your own two keys, the kit plus your passkey, still pay anywhere at once.
- **The vault keeps its own heir, but shares the account's clock.** The app links every new vault to its account during setup, so any owner-signed action in your Lifeboat also keeps the vault's 180-day switch off. A link can only hold the switch back, never bring it forward, and an unreadable account falls back to the vault's own clock. The app warns, with a one-tap fix, when the vault's heir differs from the account's or the vault isn't linked. The shared demo vault runs v0.3.2 and is linked to Mum's demo Lifeboat `CBETDKL5…KSQJ` ([Dec 29 link tx](https://stellar.expert/explorer/testnet/tx/40c131a81d0b36e2ef638c25c7f60842253ff9b74ac6e57420955fe7d89672e6)). Vaults made before Dec 26 run the older contract, which can't link: for them, "I'm still here" resets both clocks.
- **Anonymous scam reports use BN254, which is not post-quantum.** They only protect an advisory signal: nothing that moves money or changes rules ever relies on them. Joining the group is public (only the reports are anonymous); eligibility (7 days, $50) is checked when joining, not at each report; the relayer that submits a report sees the reporter's IP address; and each member may report many addresses, but each address only once and at a quarter of a full report's weight.

## Stellar standards we follow

| Standard | Where |
|---|---|
| Custom account `__check_auth` (default deny) | `contracts/lifeboat-account` |
| CAP-87 ML-DSA-65 host function (Protocol 30) | guardian veto, freeze, rescue, approve, recovery |
| WebAuthn passkeys, OpenZeppelin's audited verifier and wire format | owner signatures, so Smart Account Kit wallets can sign the same way |
| SEP-41 tokens / Stellar Asset Contracts | every transfer |
| SEP-40 oracles (Reflector, RedStone) | `price-guard` median |
| SEP-1 `stellar.toml`, SEP-45 web auth for contract accounts, SEP-24 interactive deposit and withdrawal | naira cash-out and top-up |
| CAP-84 muxed contract addresses (`W…`) | exchange deposits |
| Circle CCTP v2 (CctpForwarder) | deposit from Ethereum Sepolia (run live), Base Sepolia (same code, not run live) |
| Model Context Protocol (official `@modelcontextprotocol/sdk`) | `services/mcp`, queue-only |

We use official packages where one exists. Our own SEP-45 client exists because, as of 2026-12-17, neither `@stellar/stellar-sdk` 17.5 nor `@stellar/typescript-wallet-sdk` 6.0 implements SEP-45: the wallet SDK supports SEP-10, which is for `G…` accounts only. Our client is tested end to end against SDF's test anchor (`anchor:e2e`).

**For AI agents:** [`SKILL.md`](SKILL.md) explains how an agent can safely use Lifeboat, including what it can never do. [`llms.txt`](apps/web/public/llms.txt) is served at https://lifeboat-theta.vercel.app/llms.txt.

## Reused libraries and credits

**Pre-existing code: none.** This repository's first commit is Dec 15, 2026, after submissions opened on Dec 14, and every line of Lifeboat's own code was written during the hackathon. Everything below is a third-party library or a published format we use or align with, not code we wrote before.

- **OpenZeppelin stellar-contracts** (MIT): WebAuthn verifier and wire format, pinned at commit `a3725b8`.
- **Starseal, Perch, nido:** the ML-DSA key and signature format we align with.
- **Reflector** and **RedStone:** testnet price feeds.
- **Semaphore** (Privacy & Scaling Explorations, MIT): `@semaphore-protocol/identity`, `group` and `proof` 4.14.5, the official v4 trusted-setup verification keys (embedded in `contracts/scam-radar/src/semaphore_vk.rs` with their source URL and SHA-256), and `snarkjs`. **`soroban-poseidon`** 30.0.0 (SDF): circomlib-compatible Poseidon for the on-chain tree. **[edenbd1/semaphore-stellar](https://github.com/edenbd1/semaphore-stellar)** (MIT): its notes on Soroban's BN254 point encoding and its rejection of non-canonical public inputs guided our verifier; our group, eligibility and report logic are our own.
- **SDF test anchor** (`testanchor.stellar.org`): SEP-45 / SEP-24. **Circle CCTP v2:** cross-chain USDC.
- **Contracts and tooling:** `soroban-sdk` 30, `stellar-cli` 30, `fips204`, `p256`, `ed25519-dalek`, `proptest`, `cargo-fuzz`, Kani, `stellar-registry-cli`.
- **TypeScript:** `@stellar/stellar-sdk`, `@noble/post-quantum`, `@noble/curves`, `@noble/hashes`, `@modelcontextprotocol/sdk`, `@anthropic-ai/sdk`, `@stellar/freighter-api`, `web-push`, `viem`.
- **Web:** React, Vite, Tailwind CSS, shadcn/ui (Base UI), framer-motion, lucide, sonner, qrcode.react. **API:** Bun, SQLite.

Built for Stellar Hacks: Full Orbit, December 2026.

## License

MIT. See [LICENSE](LICENSE).
