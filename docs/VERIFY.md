# VERIFY.md — day-1 checks

> **Pre-hackathon research notes.** Collected 2026-12-11 (UTC), before the submission window opened. No project code was written.
> - Facts marked **[checked]** were read on testnet by us with read-only simulations (`stellar contract invoke --send=no`). No transactions were sent.
> - Facts marked **[source]** come from public docs or issues, linked inline.
> - Facts marked **[unconfirmed]** still need to be tested on build day 1.

## Summary

| # | Question | Answer | Gate impact |
|---|---|---|---|
| V1 | ML-DSA-65 cost and size | **Fits.** ~4.7M CPU and a ~6.7 KB transaction for one ML-DSA-65 signer on testnet; failure traps | **Gate passes on paper.** No fallback needed; confirm with our own script on day 1 |
| V2 | Passkeys in our `__check_auth`; OZ base? | Passkeys: yes (`secp256r1_verify` + OZ WebAuthn format). **OZ `stellar-accounts` 0.8.0 is still on soroban-sdk ^28**, while ML-DSA needs sdk 30 | **Decision needed on day 1** (see V2) |
| V3 | Oracles live on testnet | **Reflector and RedStone are live with fresh XLM prices; Chainlink has a proxy** | Price guard MVP and the 2-oracle median are both possible |
| V4 | Deposits to C-addresses, muxed contracts | SAC transfers to C work. **CAP-84 muxed contract addresses (`W…`) are live in P30.** Exchange support varies | Document the workaround |
| V5 | Fee sponsorship | Launchtube is discontinued. **OZ Stellar Channels testnet is free with an API key**; our own relayer is simple | Use Channels, with our own relayer as fallback |
| V6 | WebAuthn PRF | Android Chrome: good. iOS Safari 18.4+ with iCloud Keychain: works. Third-party password managers and Firefox: patchy | Use PRF when it's there; passphrase fallback; always offer a backup export |
| V7 | ML-DSA format of Perch, nido and Starseal | Shared format: `key_data = sha256(pk)`, `sig_data = XDR map {public_key, signature}`, pure ML-DSA, context `"nido-mldsa-v1"` | Reuse the format; document what differs |

---

## V1 — ML-DSA host functions (CAP-87, Protocol 30 "Bell")

**API and behaviour**
- **Rust API** (soroban-sdk 30.0.0, `soroban_sdk::crypto::Crypto`) [source: docs.rs/soroban-sdk/30.0.0]:
  ```rust
  pub fn ml_dsa_44_verify(&self, public_key: &BytesN<1312>, message: &Bytes, signature: &BytesN<2420>, context: &Bytes)
  pub fn ml_dsa_65_verify(&self, public_key: &BytesN<1952>, message: &Bytes, signature: &BytesN<3309>, context: &Bytes)
  pub fn ml_dsa_87_verify(&self, public_key: &BytesN<2592>, message: &Bytes, signature: &BytesN<4627>, context: &Bytes)
  ```
- **Host level:** `verify_sig_ml_dsa_{44,65,87}(public_key, msg, signature, context)` in module `"c"`, returning `Void` [source: [CAP-87](https://github.com/stellar/stellar-protocol/blob/master/core/cap-0087.md)].
- **A failed verification traps.** It returns no bool; every failure is `Error(Crypto, InvalidInput)`. Causes include a wrong length, a malformed signature, a context over 255 bytes, or a bad signature.
  - Design consequence (already in our build spec): a bad guardian signature makes the whole call fail atomically.
  - Tests must use `try_` client calls or `#[should_panic]`.
- **Pure FIPS 204 ML-DSA**, not HashML-DSA. The message is passed in full, so we pass our 32-byte digest.
- **Context:** 0–255 bytes; empty is valid.

**Cost**
- The cost model has 9 new cost types (86–94): decoding the key and the signature are constant, and verification is linear in message plus context length.
- Final calibration was "TBD" in the CAP text, so the numbers may still shift.
- Measured with the soroban-sdk 30 test budget, verifier call only [source: [OZ #1014](https://github.com/OpenZeppelin/stellar-contracts/issues/1014)]:

  | Parameter set | CPU instructions |
  |---|---|
  | ML-DSA-44 | 2,111,388 |
  | ML-DSA-65 | 3,163,545 |
  | ML-DSA-87 | 4,858,598 |

- **Testnet, full transaction**, OZ multisig with an External ML-DSA signer [source: OZ #1014 comment; self-reported]:

  | Scenario | CPU | Tx bytes | Fee (stroops) |
  |---|---|---|---|
  | Ed25519 | 2,367,651 | 1,440 | 11,124 |
  | ML-DSA-65 | 4,696,039 | 6,708 | 23,333 |
  | Hybrid Ed25519 + ML-DSA-65 | 5,950,528 | 7,056 | 24,486 |

  An independent demo reports 4,682,229 CPU and 6,708 bytes for ML-DSA-65 [source: [brunomlr/mldsa-smart-account-demo](https://github.com/brunomlr/mldsa-smart-account-demo)].

**Conclusion**
- An ML-DSA-65 veto or rescue costs about 2× an Ed25519 action, at under 0.003 XLM in fees in this day-1 spike (a bare veto; the full contract's veto cost 0.046 XLM in the Dec 29 demo, see `bun run fees`). **V1 passes.**
- No fallback is needed. The passkey-guardian fallback from our build spec stays shelved.
- **To do on day 1:**
  - Reproduce the gate: an ML-DSA-65 **veto** plus a **rescue to the vault** on testnet, from a script.
  - Record our own CPU, byte and fee numbers.
  - Check a rescue that moves 3 assets, to confirm the worst-case budget.

**Storage note**
- An ML-DSA-65 public key is 1,952 bytes. Three guardians stored directly would mean about 5.9 KB of instance storage, read on every call.
- **Plan:** follow the shared format. Store only `sha256(pk)` (32 B) per guardian, and pass the full key inside `sig_data` with each guardian action. The contract checks `sha256(pk) == stored hash` before verifying.
- Guardian actions are rare, so the extra transaction bytes are cheap, and instance storage stays small for every owner transfer.

## V2 — Passkeys inside our `__check_auth`, and the OZ base

**Passkey verification is available**
- soroban-sdk 30 has `secp256r1_verify(&self, public_key: &BytesN<65>, message_digest: &Hash<32>, signature: &BytesN<64>)`, which panics on failure.
- OZ `stellar_accounts::verifiers::webauthn::verify(e, signature_payload: &Bytes, pub_key: &BytesN<65>, sig_data: &WebAuthnSigData) -> bool` checks:
  - the type is `webauthn.get`;
  - the challenge is base64url(digest);
  - the UP and UV bits are set;
  - the BE/BS bits are consistent;
  - the signature over `sha256(authData ‖ sha256(clientDataJSON))` is valid.
- OZ WebAuthn format: the key is 65 bytes uncompressed (`0x04…`); `WebAuthnSigData { signature: BytesN<64>, authenticator_data: Bytes, client_data: Bytes }`; `client_data` is at most 1024 bytes.

**The blocker: SDK versions**
- `stellar-accounts` **0.8.0** (latest stable, 2026-10-20) declares `soroban-sdk = "^28.0.0"` [checked: crates.io API]. It has no pre-releases on crates.io.
- OZ's move to sdk 30 is [#995](https://github.com/OpenZeppelin/stellar-contracts/issues/995), with PR #1021. It moved to "Review" on **2026-12-11**.
  - It's blocked by `soroban-poseidon` and `ultrahonk_soroban_verifier`. Both are for the *confidential token* crate, not accounts.
- GitHub `v0.9.0-rc.1` (2026-12-04) is pre-audit, and its sdk version is [unconfirmed]. The brunomlr demo ran it unmodified and put ML-DSA in a **separate** sdk-30 verifier contract.
- **Why we can't simply mix versions:**
  - Two soroban-sdk major versions can't be linked into one Wasm.
  - An sdk-28 test `Env` uses host 28, which has no ML-DSA host functions. Our property tests on guardian paths need an sdk-30 test host.
  - So `lifeboat-account` **must be built on sdk 30**.

**Decision on 2026-12-14, in this order:**
1. **If OZ PR #1021 has merged, or a `stellar-accounts` release on sdk 30 exists:** depend on it, pinned by version or git commit.
   - Use OZ smart-account context rules for owner signing (WebAuthn verifier).
   - Implement the Lifeboat rules as our own policy and admin functions on top.
   - This matches our build spec's default.
2. **Otherwise:** pin `stellar-accounts` by **git commit from the PR #1021 branch**. The accounts crate doesn't depend on poseidon or ultrahonk. Record it in VERSIONS.md as a pre-release.
3. **Last resort:** write our own `CustomAccountInterface` on sdk 30.
   - Keep OZ wire formats (`WebAuthnSigData`, `AuthDigestPreimage`) so the Smart Account Kit clients still work.
   - Port the WebAuthn checks, citing the license (the OZ license is [unconfirmed]; check before copying) and crediting OZ.
   - Record this as a deviation from the §4 default in VERSIONS.md.

**Fit note**
- OZ policies receive the full `Context` in `enforce()` and can panic. A custom "Lifeboat policy" on a `Default` rule could enforce the USD caps.
- But OZ's limits apply **per rule**:
  - at most 15 signers and 5 policies per rule;
  - its built-in `spending_limit` is per token, counted in ledgers, with at most 815 history entries.
- Our two separate USD ring buffers, default deny, and the approve and allowlist rules are therefore **our own code**. OZ gives us the signer, verifier and rule plumbing.

## V3 — Oracles on testnet

All values below are **[checked]** at 2026-12-11 ~12:35 UTC by read-only simulation.

**Reflector (SEP-40)**
- The interface is standard SEP-40, version 7:
  - `lastprice(asset) -> Option<PriceData { price: i128, timestamp: u64 }>`
  - `prices(asset, records) -> Option<Vec<PriceData>>`
  - `Asset = Stellar(Address) | Other(Symbol)`
- Reads are **free and need no auth**. The `fee_config` (XRF token `CBULLEXCJPG2734I5V62IMZSCM3GOH3L55BHKNBIDRK2QIR5YH4SN6IJ`) only charges for sponsoring asset retention (`extend_asset_ttl`).
- Feeds:

  | Feed | Testnet contract | Decimals | Resolution | Base | Assets |
  |---|---|---|---|---|---|
  | External CEX/DEX | `CCYOZJCOPG34LLQQ7N24YXBM7LL62R7ONMZ3G6WZAAYPB5OYKOMJRN63` | 14 | 300 s | `Other(USD)` | BTC, ETH, USDT, XRP, SOL, **USDC**, ADA, AVAX, DOT, MATIC, LINK, DAI, ATOM, **XLM**, UNI, **EURC** |
  | Fiat FX | `CCSSOHTBL3LEWUCBBEB5NJFC2OKFRC74OWEIJIZLRJBGAAU4VMU5NV4W` | 14 | 300 s | `Other(USD)` | **EUR**, GBP, CHF, CAD, MXN, ARS, BRL, THB, XAU |
  | Stellar DEX | `CAVLP5DH2GJPZMVO7IJY4CVOD5MWEFTJFVPD2YY2FQXOQHRGHK4D6HLP` | 14 | 300 s | `Stellar(CA2E53…GHY7)` | Stellar SAC addresses |

- Sample `lastprice` results (ts = 1796992500):
  - XLM = 12029723947883 → **$0.12030**
  - USDC = **$1.00060**
  - EURC = **$1.08297**
  - EUR (FX) = **$1.08380**
- **Freshness rule:** `last_timestamp` matched wall-clock time, so the feeds are updating every 5 minutes. Refuse a price when `now − timestamp > 2 × resolution` (600 s); this value is tunable.
- **Note:** Reflector reports USDC at 1.0006, not exactly 1.0. The MVP keeps USDC = 1.0 as our build spec says. The stretch median may use live prices for USDC, EURC and XLM; document the choice.

**RedStone**
- Testnet multi-feed adapter: `CBIHT4HVRIT5OMVLSXZ44J2ZAXYBDDGOSCN3LTN2DOC6SWHDS5IP6BK3`.
- Interface: `read_price_data_for_feed(feed_id: String) -> Result<PriceData { price: U256, package_timestamp: u64 /*ms*/, write_timestamp: u64 /*ms*/ }>` and `read_prices(Vec<String>) -> Vec<U256>`.
- **8 decimals; timestamps in milliseconds.**
- Feeds on testnet: BTC, ETH, XLM, USDC, PYUSD, SolvBTC [source: [Stellar oracle providers](https://developers.stellar.org/docs/data/oracles/oracle-providers)].
- Sample: XLM = 12030964 → **$0.12031**, which agrees with Reflector to within 0.01%. USDC = $0.99990.

**Chainlink**
- Testnet Data Feeds proxy: `CBUF6IADAWPWIDWRTHJNINKXHG2UTIQ6TU2F2HRAXWAI7OT3KJPKK6O4`.
- Interface: `latest_round(data_id: BytesN<32>, decimals) -> Round { answer: I256, round_id: u64, timestamp: u64 }`. Not SEP-40.
- The XLM/USD `data_id` is **[unconfirmed]**; find it on day 1 from Chainlink's feed list.

**Others on testnet (not needed):** Pyth verifier `CAYFT5JE3UQTKT4Q6ZOZK4FXVYVT6RE3MFC7STA4UB6WAEGBT65MRU52` (pull model, needs a subscription), DIA, Band.

**Plan**
- **MVP:** Reflector CEX feed for XLM; USDC and EURC = 1.0. For EURC, optionally use the EUR rate from the FX feed (rule in §5.3).
- **Stretch:** median of Reflector + RedStone (+ Chainlink if the data_id is found).
  - Normalize all prices to 7 decimals.
  - Refuse if fewer than 2 prices are fresh or they diverge by more than 2%.
- Mock-oracle tests must cover 14, 8 and 18 decimals, plus second and millisecond timestamps. All three are real cases on testnet.

## V4 — Deposits to C-addresses; muxed contract addresses

- **SAC transfers to a C-address work** from any Soroban-aware sender [source: [send-and-receive-c-accounts](https://developers.stellar.org/docs/build/guides/transactions/send-and-receive-c-accounts)].
- A *classic* `Payment` operation can't target a C-address. Exchanges that only send classic payments can't pay a Lifeboat directly.
- **CAP-84 muxed contract addresses are live in Protocol 30** [source: [CAP-84](https://github.com/stellar/stellar-protocol/blob/master/core/cap-0084.md), status Implemented]:
  - Strkey prefix `W`, version byte `0xb0`; the payload is the 32-byte contract ID plus an 8-byte big-endian ID.
  - The transfer event has the plain C-address in its topics, and `to_muxed_id: u64` in its data.
  - JS SDK ≥ 17.3.0 parses `W…`.
  - SDK 30: `MuxedAddress::address()` returns the C-address and `::id()` returns the ID. **Never** assume a muxed address is an account.
- **Exchange support for C or W destinations varies by exchange [unconfirmed].** One provider documents token withdrawals to C-addresses as SAC `transfer` invocations, but blocks native XLM to C-addresses.
- **Workaround to document in the README:** "Deposit from any chain" via CCTP (B1), the SEP-24 anchor top-up (B2), or a send from any Soroban-aware wallet. An exchange that can't pay a C-address can pay the owner's G-address, and the user forwards from there (it isn't protected until it lands).

**B1 (CCTP) facts** [source: [Circle CCTP Stellar](https://developers.circle.com/cctp/references/stellar)]
- CCTP V2. The Stellar **domain is 27**.
- Testnet contracts:
  - TokenMessengerMinter `CDNG7HXAPBWICI2E3AUBP3YZWZELJLYSB6F5CC7WLDTLTHVM74SLRTHP`
  - MessageTransmitter `CBJ6MTCKKZG73PMDZCJMSFRD7DQEMI4FKDH7CGDSV4W6FHCRBCQAVVJY`
  - **CctpForwarder** `CA66Q2WFBND6V4UEB7RD4SAXSVIWMD6RA4X3U32ELVFGXV5PJK4T4VSZ`
- **Always** set `mintRecipient = destinationCaller = CctpForwarder`, and put the Lifeboat C-address in the hook data as `forwardRecipient`.
  - Hook data layout: 24 zero bytes, then u32 version 0, then u32 length, then the strkey as UTF-8.
  - Circle warns that a user account as `mintRecipient` means funds are stuck forever.
- Stellar USDC has 7 decimals and CCTP uses 6, so the destination multiplies by 10.
- **[unconfirmed]:** the testnet USDC SAC ID, and which source testnets are supported (Base Sepolia?). Check Circle's USDC addresses page and its supported-chains page on day 1.

## V5 — Fee sponsorship

- **Launchtube is discontinued.** SDF points to **OpenZeppelin Stellar Channels** [source: [Stellar docs](https://developers.stellar.org/docs/tools/openzeppelin-relayer)].
  - Testnet endpoint: `https://channels.openzeppelin.com/testnet`.
  - It's free under a fair-use policy. The API key comes from `https://channels.openzeppelin.com/testnet/gen`, and **the user must generate it**. It goes in `.env`, never committed.
  - npm: `@openzeppelin/relayer-plugin-channels` **0.21.1** [checked: npm].
  - Usage: `new ChannelsClient({ baseUrl, apiKey })` then `submitSorobanTransaction({ func, auth })`.
  - Whether it accepts auth entries with address credentials signed by a contract account or passkey is **[unconfirmed]**. It passes them through as XDR, so it should, but test it on day 1.
- **Fallback (simple and robust):**
  - Our `services/relayer` uses its own funded testnet G-key as the **transaction source account**.
  - Lifeboat authorization lives entirely in Soroban auth entries with address credentials, which the passkey or guardian signs. So the relayer never needs user keys and doesn't even need a fee-bump.
  - It simulates, assembles, signs as source and submits, with per-account rate limits. This matches the threat model: a compromised relayer can only refuse service.

## V6 — WebAuthn PRF (encrypting the guardian's ML-DSA key)

**Support** [sources: [caniuse](https://caniuse.com/mdn-api_credentialscontainer_create_publickey_option_extensions_prf), Corbado tests (Aug–Sep 2026), Apple/WebKit forums]:
- **Android Chrome (≥147) / Google Password Manager:** PRF is on by default. Best support.
- **iOS / macOS Safari 18.4+ with iCloud Keychain:** works. Older reports show PRF failing in the cross-device QR flow on 18.x.
- **Third-party password managers:** inconsistent. For example, Bitwarden on iOS Safari returns no PRF values.
- **Firefox Android:** status contradictory.
- **YubiKey Bio on iOS 26.5:** no PRF (open WebKit bug).

**Plan**
1. At guardian invite, request `prf: { eval: { first: salt } }` on create and then on get.
2. If `getClientExtensionResults().prf.results.first` exists, derive an AES-GCM key with HKDF-SHA256 and encrypt the ML-DSA seed.
3. Otherwise, fall back to a **passphrase**: Argon2id via `@noble/hashes` (params tuned for cheap Android), then AES-GCM.
4. **Always** offer an exported encrypted backup (file or QR), and the CLI's air-gapped signing.
5. Store a 32-byte **seed**, not the expanded ML-DSA secret key. Keygen is deterministic from the seed.

## V7 — ML-DSA format used by Starseal, Perch and nido

The shared ("nido-mldsa-v1") format [sources: [Starseal README](https://github.com/Starseal-soroban/Starseal) (MIT), [OZ #1014](https://github.com/OpenZeppelin/stellar-contracts/issues/1014), [Perch #213](https://github.com/stellar-registry/perch/issues/213), [Starseal #21](https://github.com/Starseal-soroban/Starseal/issues/21)]:
- `key_data = sha256(public_key)`, a 32-byte `BytesN<32>`. OZ caps external key data at 256 bytes.
- `sig_data` = XDR `ScMap { Symbol("public_key"): Bytes, Symbol("signature"): Bytes }`. For ML-DSA-65 that's 5,332 bytes.
- **Pure** ML-DSA.Sign (hedged or deterministic), context = UTF-8 **`"nido-mldsa-v1"`**.
- The parameter set is chosen by public-key length. Starseal supports 44, 65 and 87; Perch and nido support 65 only.
- The signed message is the OZ auth digest: `sha256(xdr(AuthDigestPreimage { account, signature_payload, context_rule_ids }))` in stellar-accounts 0.8.0. Clients built on 0.7.x compute a different digest.
- Verifier API (Starseal / OZ prototype): `verify(hash: Bytes, key_data: BytesN<32>, sig_data: Bytes)`, `canonicalize_key`, `batch_canonicalize_key`.
- JS signing in the ecosystem: `ml_dsa65.sign(digest, secretKey, { context })` from `@noble/post-quantum` **0.7.1**.
  - **npm latest is now 0.8.0** (released 2026-12-08) [checked]. Check for API changes, and pin whichever version reproduces the Starseal test vectors.
- **Not aligned:** Crossmint's signers use an **empty** context. nido's own repo docs don't describe the ML-DSA format (the claim comes from nidohq/nido PR #144) [unconfirmed]. brunomlr's demo has **no license**, so don't reuse its code.

**Lifeboat alignment plan**
- **Same:** the key binding (`sha256(pk)`), the `sig_data` map encoding, pure ML-DSA-65, and the context `"nido-mldsa-v1"`. A guardian key made with Starseal or Perch tooling therefore works in Lifeboat, and vice versa for signing.
- **Different, and must be documented:**
  - Guardian actions (`veto`, `freeze`, `rescue`, `guardian_approve`, upgrade approval) are explicit contract calls, not `__check_auth` signers.
  - Their message is the **LIFEBOAT-v1 action digest** from our build spec (domain tag, network hash, contract, action, params, nonce, expiry ledger), not the OZ auth digest.
  - Cross-protocol replay is impossible: the preimages differ structurally (the "LIFEBOAT-v1" prefix and SHA-256), and we add a nonce and an expiry.
- **Shared test vectors:** generate them once with `@noble/post-quantum` in TS, then assert them byte for byte in the Rust tests (fips204 or RustCrypto `ml-dsa` as a dev-dependency) and in the contract.

---

## Toolchain status (to transcribe into VERSIONS.md on 2026-12-14)

| Tool | Installed | Needed / latest | Action |
|---|---|---|---|
| rustc / cargo | 1.97.1 | ≥ 1.91 (soroban-sdk 30 MSRV) | ok |
| Wasm target | `wasm32v1-none` installed | `wasm32v1-none` | ok |
| **stellar-cli** | **25.2.0** | **≥ 30.0.0** (latest 30.0.1); sdk-30 contracts *must* be built with cli v30 | **upgrade before day 1** |
| soroban-sdk | — | **30.0.0** (2026-11-24) | pin |
| stellar-accounts (OZ) | — | 0.8.0 is on sdk ^28 → see V2 decision | decide on 12-14 |
| bun / node | 1.4.2 / 25.6.0 | — | ok |
| @stellar/stellar-sdk | — | 17.5.0 | pin |
| @noble/post-quantum | — | 0.8.0 (ecosystem vectors use 0.7.1) | pin after a vector check |
| @noble/hashes | — | 2.5.0 | pin |
| smart-account-kit | — | 0.11.1 | check compatibility with the chosen OZ version |
| @openzeppelin/relayer-plugin-channels | — | 0.21.1 | pin |

**Notable soroban-sdk 30 breaking changes:**
- `#[contract]` structs can't have fields.
- `#[contracttype]` enums can't be passed to `panic_with_error!`; use `#[contracterror]`.
- `MuxedAddress` may be a contract.
- Known issue #2125: dependency-crate contracttype specs can go missing without LTO.

## Day-1 checklist (from 2026-12-14 16:00 UTC)

1. `date -u` → set the git identity → `git init`.
2. Upgrade stellar-cli to 30.0.x. Recheck the status of OZ PR #1021 / #995, then make the V2 decision.
3. The user generates the OZ Channels testnet API key (puts it in `.env`).
4. Gate script: ML-DSA-65 guardian **veto** plus **rescue to the vault** on testnet. Record CPU, bytes, fee and the tx hashes here.
5. Confirm: Chainlink XLM `data_id`; Circle testnet USDC SAC ID and CCTP source chains; whether Channels accepts contract-account auth; whether the SEP-24 test anchor accepts SEP-45 JWTs.
6. Check `@noble/post-quantum` 0.8.0 against the Starseal test vectors.

Throwaway research identity: `lb-research` (testnet only) was created in the stellar-cli key store, outside the repo, for read-only simulations. It is not a project key.

---

## Gate result (2026-12-15, testnet): **PASSED**

`bun run gate` (`scripts/gate.ts`) results, all on testnet. The full record is in `deployments/testnet-gate.json`.

| Step | Tx | CPU instructions (simulated) |
|---|---|---|
| Deploy price-guard (XLM = median of Reflector + RedStone) | [124c7023…](https://stellar.expert/explorer/testnet/tx/124c7023a92d1ce1f64aabd4c9055ec71cf3d45b17fe98d45c699c9c8c97cce7) | — |
| Deploy account (passkey owner, 1 ML-DSA-65 guardian) | [7a2a0795…](https://stellar.expert/explorer/testnet/tx/7a2a07957458df2429710b2cc3c8e7516877f9ec1b034d9c866d43696860b076) | — |
| Instant transfer, 10 XLM: passkey → `__check_auth` → price guard → 2 oracles | [bf71e522…](https://stellar.expert/explorer/testnet/tx/bf71e5226f1535d17d10fe878a209746fd8506948fff2225461853ab4cde65e3) | 7,871,929 |
| Over-cap instant transfer (1,500 XLM ≈ $177) | refused in simulation by `__check_auth` | — |
| Queue 1,500 XLM (24h tier) | [4efad4d8…](https://stellar.expert/explorer/testnet/tx/4efad4d80bcbabe91215a62ee1193495a53398c494e33afb1c5df6f8284dfc5b) | — |
| **Guardian veto (ML-DSA-65)** | [874e4686…](https://stellar.expert/explorer/testnet/tx/874e4686a4f7c44ed32e080418e088091e1c7ef10f501cf142d36a522d5ef73a) | 4,388,074 |
| **Guardian rescue → vault (all 1,990 XLM)** | [47d67eff…](https://stellar.expert/explorer/testnet/tx/47d67eff66136566a33bd866224dcdf305c9d3ad311e6b11bca80970ab2c9242) | 4,503,229 |

- The SDK's TypeScript `actionDigest` matched the contract's `action_digest` byte for byte on testnet.
- The ML-DSA-65 signatures came from `@noble/post-quantum` 0.8.0 (pure, context `nido-mldsa-v1`) and were verified by the CAP-87 host function. That is cross-implementation interop: the Rust tests sign with `fips204`.
- Local test budget: guardian veto ≈ 2.98M CPU; `__check_auth` (passkey + transfer + price) ≈ 3.47M CPU.
- **Conclusion: V1 holds in practice. ML-DSA-65 stays on every guardian path, and the passkey fallback isn't needed.**
