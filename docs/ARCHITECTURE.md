# Architecture

Lifeboat is five Soroban contracts, one TypeScript SDK, one backend process and one PWA. Everything that can move money is in the contracts. Everything else can fail, lie or be hacked without moving a cent.

```mermaid
flowchart TB
  subgraph Devices
    O["Owner phone (PWA)<br/>passkey P-256 · freeze-only key ed25519<br/>duress PIN → decoy account"]
    G["Guardian (PWA or CLI)<br/>ML-DSA-65 key, PRF- or passphrase-encrypted<br/>air-gapped: multi-part QR"]
    W["Any Stellar wallet<br/>@lifeboat/sdk protect()"]
    A["AI client<br/>MCP: read + request-only"]
  end
  subgraph API["api (Railway, one Bun process, no user keys)"]
    R[relayer<br/>tx source pays fees, allowlist, rate limits]
    I[indexer<br/>getEvents → SQLite]
    AL[alerts<br/>Telegram · WhatsApp · Web Push · in-app]
    K[keeper<br/>TTL extension · opt-in execute · decoy activity]
    C[Copilot<br/>rules engine 0–100 + optional Claude wording]
  end
  subgraph Stellar["Stellar testnet (Protocol 30)"]
    F[lifeboat-factory<br/>no authority after deploy]
    L[lifeboat-account<br/>default-deny __check_auth]
    V[lifeboat-vault<br/>2 keys to spend · heir switch]
    P[price-guard<br/>Reflector + RedStone median]
    S[scam-radar<br/>advisory, weighted, decays]
  end
  O -- auth entries only --> R
  G -- ML-DSA signatures --> R
  W --> R
  A -. queue / propose only .-> R
  R --> L
  F -- deploys --> L
  L -- prices --> P
  L -- rescue only --> V
  L -- veto + mark scam --> S
  I --> AL --> G
  I --> C --> G
  K --> L
```

## The contracts

| Contract | What it does | What it can never do |
|---|---|---|
| `lifeboat-account` | The smart account. `__check_auth` inspects every auth context: transfers must fit a rolling 24h USD cap; `approve` counts the full allowance; other calls must be on a delayed allowlist; deploys are rejected. Big transfers are `queue`d and wait 24/48/72h. Guardians (ML-DSA-65) veto, freeze, rescue, release early, start inheritance. Admin changes go through a 48h queue any guardian can veto. | Pay anyone the owner didn't choose. Pay out while frozen, except a rescue to the vault. |
| `lifeboat-vault` | Where a rescue lands. Spending needs the offline recovery key plus the owner's passkey (optional: recovery key plus one guardian). After 180 days of inactivity it can pay only the committed heir; once linked to its account, the account's activity counts too. | Be spent from the phone alone. |
| `lifeboat-factory` | Deploys accounts with salt = hash(owner key ‖ full config) and only with the owner's signature over that config. | Upgrade, pause or touch an account after deploy. |
| `price-guard` | USD value of an amount: median of fresh sources (Reflector, RedStone), USDC = 1. Refuses stale, zero, divergent or missing prices. | Price an unknown token: unknown = +∞, so it waits. |
| `scam-radar` | Public list of reported addresses. Reports come only from a guardian veto, weighted by the reporting Lifeboat's age and balance, and decay over time. Flagged addresses can appeal. | Block or move money. Advisory only. |

Pure policy math (the rolling ring, delay tiers, "is this a tightening?") lives in `lifeboat-common/src/policy.rs`. The same file is compiled into the contract and checked by Kani in `policy-proofs`.

## The five exits

Every way money can leave, and who chose the destination:

```mermaid
flowchart LR
  B[(Lifeboat balance)]
  B -- "1 Instant · owner signs · within cap" --> D1[owner's recipient]
  B -- "2 Queued · waits 24/48/72h · vetoable" --> D2[owner's recipient]
  B -- "3 Scheduled · set up via 48h path" --> D3[committed recipient]
  B -- "4 Rescue · guardian starts" --> D4[committed vault]
  B -- "5 Inheritance · 180d idle + 30d wait" --> D5[committed heir]
```

Freeze stops 1, 2, 3 and 5. Rescue still works while frozen. The proptest `money_only_leaves_to_owner_chosen_destinations` runs random action sequences and checks the balance only drops through these exits.

## Flows

### Send: instant or waits

```mermaid
sequenceDiagram
  participant App as Owner app
  participant SDK as @lifeboat/sdk
  participant Rel as relayer
  participant Acc as lifeboat-account
  participant PG as price-guard
  App->>SDK: send(asset, to, amount)
  SDK->>Rel: simulate transfer (passkey-signed auth entry)
  Rel->>Acc: __check_auth
  Acc->>PG: usd_value(asset, amount)
  alt fits the rolling 24h cap, not frozen
    Acc-->>Rel: ok → submitted, fee sponsored
  else over the cap, unpriced, or contact not active yet
    Acc-->>SDK: OverInstantCap / Unpriced
    SDK->>Rel: queue(asset, to, amount)
    Acc-->>App: queued, executable_after = now + tier delay
    Note over Acc: event "queued" → indexer → Copilot → guardian alert
  end
```

The app shows the result before signing: `predictTransfer` (SDK) mirrors the policy, and `POST /simulate` asks the chain.

### Guardian veto with the Copilot

1. `queued` event → indexer → alerts (Telegram, WhatsApp, Web Push, in-app) to guardians **and the owner's other devices**.
2. The guardian app calls `POST /copilot/explain`. The score uses on-chain history (new recipient? amount compared with normal? time of day?), scam-radar, and app context. Wording is in English, Pidgin, Yorùbá, Hausa or Igbo. With `ANTHROPIC_API_KEY` set, Claude rewrites the explanation; without it, the rule text is used. The score never changes.
3. The guardian signs `Veto(id)` with ML-DSA-65 and submits it through the relayer (or offline, see below). Optionally they mark the recipient as a scam, which reports it to `scam-radar`.

### Duress: decoy plus silent freeze

The duress PIN is a client-side choice: the app opens the **decoy account** (same Wasm, its own passkey and small real balance). In the same moment it signs `freeze()` with the freeze-only key (ed25519, nonce + expiry) and the relayer submits it; alerts go out. The contract never knows about "duress". Early approval is then blocked for 24h after the freeze (contract-enforced), so a robber can't push a guardian into releasing the real money.

### Rescue

`rescue(guardian_sig, assets)` moves the full balance of each listed asset to `config.vault`. There is no destination parameter. The vault needs the offline recovery key plus the owner's passkey to spend.

### Admin changes: tighten instantly, loosen slowly

`propose(Proposal)` → `apply(id)` after the delay, unless a guardian vetoes. Lower limits, removing a contact, travel mode and freeze apply instantly; anything that loosens waits 48h (contacts 24h; guardian removal 7 days, and the guardian being removed can't veto it; owner recovery 7 days, owner can veto). A Wasm upgrade needs the 48h delay **and** a guardian's ML-DSA signature.

### Money in

| Route | How | Proof |
|---|---|---|
| Stellar address | The C-address itself | `demo:e2e` |
| Exchange deposit | A CAP-84 muxed `W…` address (C-address + 64-bit id). The SAC credits the plain C-address and reports `to_muxed_id`; the indexer shows "deposit tag #id". | `deposit:e2e` |
| Any chain (CCTP V2) | Base Sepolia `depositForBurnWithHook` → Circle Iris attestation → Stellar `CctpForwarder.mint_and_forward` → the Lifeboat | `cctp:e2e` (skips without a funded Base Sepolia key) |
| Naira top-up (SEP-24) | SEP-45 web auth for the C-address, then the anchor's interactive deposit | `anchor:e2e` |

**Naira cash-out** is a transfer to the anchor's muxed `M…` address, so it follows the same policy: a big one waits and can be vetoed. The queued transfer keeps the memo id (`MuxedTo(id)`).

### Air-gapped guardian

```
online machine                          offline machine (guardian key)
lifeboat request <account> veto <id> ──► QR / text "lifeboat:<base64url json>" (~260 chars)
                                        lifeboat sign <request> --png out/
                                          → 10 QR codes "LB1:<id>:<i>/<n>:<chunk>"
lifeboat submit out/*.png (any order) ◄──  (~9.6 KB: ML-DSA-65 public key + signature)
```

`joinQrParts` checks the part count, the set id and a SHA-256 checksum before submitting. Proof: `airgap:e2e`.

## Signatures

| Signer | Scheme | Signs |
|---|---|---|
| Owner | WebAuthn passkey (secp256r1), OpenZeppelin verifier; or ed25519 for a second device or an SDK wallet | Soroban auth entries |
| Guardian | ML-DSA-65 (CAP-87 `verify_sig_ml_dsa_65`; a bad signature traps) | `SHA-256("LIFEBOAT-v1" ‖ sha256(network) ‖ contract ‖ action_tag ‖ params_xdr ‖ nonce ‖ expiry_ledger)` |
| Freeze-only key | ed25519 | `freeze()` only |
| Vault recovery key | ML-DSA-65 (offline) | vault spends, with the owner |

Per-signer nonces only go up; signatures carry an expiry ledger. The TS payload builder matches the contract byte for byte (`contracts/test-vectors` ↔ `packages/sdk/test`).

## Official packages, and why anything is custom

**Official or standard, used as-is:**

| Need | What we use |
|---|---|
| Contracts | `soroban-sdk` 30 (CAP-87 `ml_dsa_65_verify`, CAP-84 muxed contract addresses) |
| Passkey verification | OpenZeppelin `stellar-accounts` WebAuthn verifier and wire format (pinned commit, audited) |
| Chain access | `@stellar/stellar-sdk` 17.5 (RPC, XDR, contract spec) |
| Tokens | SEP-41 / Stellar Asset Contracts |
| Prices | SEP-40 oracles: Reflector, RedStone |
| Cross-chain USDC | Circle CCTP V2 contracts and Circle's Stellar `CctpForwarder` |
| Anchors | SEP-1 `stellar.toml`, SEP-24 interactive flow, SEP-45 web auth for contract accounts |
| Agents | `@modelcontextprotocol/sdk` (official MCP SDK) |
| ML-DSA off-chain | `@noble/post-quantum`; the key and signature format is shared with Starseal, Perch and nido |
| Builds | `stellar-cli` 30; GitHub build attestations; Stellar Registry |

**Custom, and why:**

| Piece | Why not an official package |
|---|---|
| The account contract (`__check_auth`) | OpenZeppelin's smart-account policies are per context rule and per token. Lifeboat needs account-wide state: freeze, two USD-priced rolling 24h buckets across all tokens, contact activation, and default deny. We still use OpenZeppelin's WebAuthn verifier unchanged. Details: docs/VERSIONS.md |
| Fee relayer (`services/relayer`) | We evaluated OpenZeppelin Stellar Channels on day 1 (Launchtube is discontinued). We built our own for two reasons: Channels needs an API key, so judges couldn't run the stack without signing up; and our relayer enforces a Lifeboat-specific default-deny policy (only verified Lifeboat Wasm hashes, and CCTP mints only when they forward to a Lifeboat). It holds no user keys. Swapping in Channels for production is a transport change |
| SEP-45 client (`packages/sdk/src/anchor.ts`) | As of 2026-12-17 neither `@stellar/stellar-sdk` 17.5 nor `@stellar/typescript-wallet-sdk` 6.0 implements SEP-45 (the wallet SDK has SEP-10, which is for `G…` accounts only). Tested against SDF's test anchor |
| Guardian Copilot | Product logic. Claude (`@anthropic-ai/sdk`) is used only for wording; a deterministic rules engine decides and works without any key |

## Off-chain services (`services/api`)

One Bun process on Railway. None of it holds a user key.

- **relayer**: builds the transaction with itself as the source account and pays the fee; users sign only their own Soroban auth entries (a fee-bump would need a user-signed envelope, which contract accounts don't have). Source-account auth is never sponsored. It only sponsors calls to known Lifeboat contracts and the functions they need, with per-account rate limits. Worst case if compromised: it refuses service.
- **indexer**: `getEvents` → SQLite, cursor-paged; `/status`, `/pending`, `/history`, `/spent`, `/stats`.
- **alerts**: Telegram (`/watch`, `/freeze`), WhatsApp Cloud API (`WATCH`, `FREEZE`), Web Push (VAPID), in-app feed. `/freeze` needs the owner to opt in and hand over the freeze-only key.
- **keeper**: extends instance TTLs, executes matured transfers for accounts that opted in, gives the decoy small believable activity.
- **copilot**: deterministic rules (eval set in `services/copilot/test`), optional Claude wording (`claude-sonnet-5-5` by default). It may hold the freeze-only key if the owner opts in.
- **mcp** (`services/mcp`, separate stdio server): `get_status`, `list_pending`, `get_policy`, `simulate_transfer`, `explain_transfer`, and two write tools that only produce *requests* for the owner to sign (`queue_transfer`, `propose_contact`).

## Storage and archival

- **Instance storage**: config, freeze state, counters, last activity.
- **Persistent storage**: queued transfers, proposals, schedules, the two rolling rings, contacts, allowlist, nonces, the inheritance claim, muxed destinations.
- Every write extends what it touched to **~120 days** (`BUMP_TO`) when fewer than ~90 days remain. Every entry point extends the instance. The keeper extends instances every 6 hours.
- Archived state is restored, not recreated, so a freeze or a queued transfer can't be "forgotten" by waiting. `__check_auth` is default-deny: a context it can't evaluate is rejected.

**If an account does archive** (nobody touched it for 120+ days and the keeper was off), its data is not lost:

1. **Automatic (Protocol 23+).** Just use the account. RPC simulation lists the archived entries, and the invoke restores them as part of the same transaction; the relayer pays. Nothing in the app changes.
2. **Explicit restore** with the CLI, for example the instance and a queued transfer:
   ```bash
   stellar contract restore --contract-id <C…> --source-account <G…> --durability persistent --key-xdr <instance-key> --network testnet
   stellar contract restore --contract-id <C…> --source-account <G…> --durability persistent --key-xdr <Transfer(id)-key-xdr> --network testnet
   ```
   Then `stellar contract extend --contract-id <C…> --ledgers-to-extend 2073600 --durability persistent …`, or run any owner action (`heartbeat`), which re-extends everything it touches.
3. **Test:** `archived_state_is_restored_intact_never_reset` lets the whole account archive, then checks that the freeze, the queued transfer, its destination and amount come back unchanged and that the rules still apply. `state_survives_near_expiry_with_ttl_extension` checks the bump-on-touch path.

We have not watched a real testnet account archive: the minimum persistent TTL makes that take months.

## Verified builds

`.github/workflows/release-contracts.yml` runs on a `v*` tag, on a clean GitHub runner with pinned Rust 1.97.1 and stellar-cli 30.0.1:

1. Archives the exact source (`stellar contract build archive`, SEP-58 `source_sha256`).
2. Builds every contract **twice from clean** and fails unless the bytes are identical.
3. Embeds `source_repo`, `source_rev` (the commit), `source_uri` and `source_sha256` in each Wasm's contract metadata.
4. Publishes a GitHub release with the Wasm files, the source archive, `SHA256SUMS`, and a Sigstore build-provenance attestation per Wasm.
5. Reports the hashes to stellar.expert's contract-validation service, the same call stellar.expert's own build workflow makes. We can't use that workflow directly, because it pins stellar-cli 28.1 and soroban-sdk 30 needs 30+.

The testnet contracts are deployed from those release files (`WASM_DIR=<dir> bun run deploy`). Anyone can check:

```bash
gh release download v0.3.2 -R codemagician1949/lifeboat
gh attestation verify lifeboat-account_v0.3.2.wasm -R codemagician1949/lifeboat
sha256sum -c SHA256SUMS                # then compare with deployments/testnet.json → wasm
stellar contract info meta --wasm lifeboat-account_v0.3.2.wasm
```

## Web app

React 19 + Vite + Tailwind 4 + shadcn/ui + framer-motion. It is a PWA with Web Push.

- `/app`: owner mode, decoy mode, Parent mode, and practice drills.
- `/guardian` and `/join`: guardian mode.
- `/stats`: public numbers, labelled testnet.

The passkey is the owner key. The app never holds a guardian's key unless that device *is* the guardian. Practice mode is the exception: it keeps every role on one device so one person can play the whole story.

## Repo map

```
contracts/   lifeboat-account · lifeboat-vault · lifeboat-factory · price-guard · scam-radar
             lifeboat-common (shared types + policy math) · policy-proofs (Kani) · test-utils · test-vectors
packages/    sdk (@lifeboat/sdk) · cli (lifeboat)
services/    api (one process: relayer, indexer, alerts, keeper, copilot) · mcp
apps/web     PWA
examples/    protected-wallet (the "Protected mode" diff)
scripts/     deploy, demo, verify, and every e2e suite
```
