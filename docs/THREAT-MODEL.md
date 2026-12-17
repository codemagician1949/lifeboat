# Lifeboat threat model

Lifeboat makes one promise: **a guardian can never choose where your money goes, and big money never moves fast without a human check.**

Money can leave a Lifeboat in exactly five ways, each to a destination the owner chose:
1. an instant transfer within the cap;
2. a queued transfer, possibly released early by a guardian;
3. a scheduled payment;
4. a rescue to the vault;
5. inheritance to the heir.

The property test `money_only_leaves_to_owner_chosen_destinations` runs random action sequences against that list.

Each row below names the test that proves the defence. Unless a row says otherwise:
- Rust tests live in `contracts/<crate>/src/test.rs` (or `test_props.rs`) and run with `cargo test --workspace`.
- TS tests live under `packages/*/test` and `services/*/test` and run with `bun test`.
- Testnet scripts run with `bun run <name>`.
- Kani proofs are in `contracts/policy-proofs` and run with `cargo kani -p policy-proofs`.

## Attacks and defences

| # | Attack | Defence | Test that proves it |
|---|---|---|---|
| 1 | Stolen, unlocked phone | Instant cap; anything bigger is queued and a guardian can veto or freeze | `instant_transfer_over_cap_is_refused`, `queued_transfer_waits_its_tier_then_executes`, `guardian_veto_stops_a_queued_transfer`, `freeze_blocks_every_exit_except_rescue` |
| 2 | Leaked or coerced passkey | Same as row 1, plus the decoy wallet opened by the duress PIN | the rows above; `demo:e2e` decoy scenes; `web:e2e` checks 13–14 (duress PIN opens the decoy, the real account freezes silently) |
| 3 | Forced transfer ("one chance") | Decoy wallet, silent freeze by the freeze-only key, guardian rescue to the vault | `freeze_only_key_can_freeze_and_nothing_else`, `rescue_goes_only_to_the_vault`, `web:e2e` 13–14 |
| 4 | Many small payments | Rolling 24h USD cap in 24 hourly buckets | `many_small_payments_hit_the_rolling_cap`, `several_transfers_in_one_tx_share_the_cap`, property `rolling_ring_never_exceeds_cap`, Kani `rolling_cap_is_never_exceeded` (not yet finished, see below) |
| 5 | Junk or unpriced token drain | An unpriced token counts as +∞ USD: never instant, and it waits the longest tier | `unpriced_token_is_refused_instantly`, `tiers_48h_72h_and_unpriced`, Kani `delay_tiers_are_monotone_and_bounded` |
| 6 | Oracle manipulation: stale, divergent or a single bad feed | Median of the oracles; freshness and spread checks; a refused price means the transfer waits | `stale_price_is_refused`, `future_price_is_refused`, `zero_and_negative_prices_are_refused`, `two_oracles_diverging_are_refused`, `one_fresh_of_two_required_is_refused`, `broken_oracle_is_refused_not_a_crash` |
| 7 | Unlimited `approve` | The full allowance counts against the cap; unlimited allowances are rejected | `approve_counts_full_allowance_and_unlimited_is_refused` |
| 8 | Malicious contract call | Default deny; the allowlist changes only through the 48h path; contract creation is denied | `unknown_contract_call_is_denied_by_default`, `allowlisted_call_needs_the_48h_path`, `contract_creation_is_denied`, fuzz `check_auth_contexts` |
| 9 | Contact-add backdoor | A contact becomes active 24h after it's added; the owner and guardians get an alert | `contact_activates_after_24h_and_uses_contact_cap`; alerts test `queued transfer names amount, recipient…` |
| 10 | Rogue guardian tries to steal | No guardian action takes a destination or an amount: rescue goes to the vault, inheritance to the heir, and early approval releases an owner-created transfer unchanged | `rescue_goes_only_to_the_vault`, `rescue_signature_covers_the_asset_list`, `scheduled_payment_pays_only_the_committed_recipient`, property `money_only_leaves_to_owner_chosen_destinations` |
| 11 | Rogue guardian locks the account | Removal takes 7 days and the guardian being removed can't veto it | `guardian_removal_takes_7_days_and_the_target_cannot_veto`, `last_guardian_cannot_be_removed` |
| 12 | Replayed or expired guardian signature | Per-guardian nonces that only go up, an expiry ledger, domain separation (network, contract, action) | `guardian_signature_replay_is_refused`, `expired_guardian_signature_is_refused`, `signature_for_another_action_traps`, `tampered_guardian_signature_traps`, `action_digest_matches_the_documented_layout`, fuzz `check_auth_signature` |
| 13 | Upgrade hijack | 48h delay, a guardian ML-DSA signature, and a guardian can veto | `upgrade_needs_a_guardian_signature`, property `admin_changes_never_apply_early_or_after_veto` |
| 14 | Vault swap | 48h delay plus veto | `vault_swap_waits_48h_and_can_be_vetoed` |
| 15 | Factory backdoor | The factory keeps no admin, upgrade or pause power | `factory_has_no_authority_over_deployed_accounts` |
| 16 | Thief rescues to themselves | The vault address is fixed; spending from the vault needs the offline recovery key plus the owner | `rescue_goes_only_to_the_vault`, `withdraw_needs_recovery_key_and_owner`, `phone_alone_cannot_withdraw`, `signatures_cover_destination_and_amount` |
| 17 | State archival lockout | TTL extended on every state change; the keeper extends it too; restore test | `state_survives_near_expiry_with_ttl_extension`; restore steps in `docs/ARCHITECTURE.md` |
| 18 | Relayer compromise | The relayer holds no user keys; it sponsors only allowlisted calls, so the worst it can do is refuse to sponsor | relayer tests `refuses a mint that forwards anywhere else`, `refuses other forwarder functions and junk messages`; `services:e2e` (allowlist and rate limits) |
| 19 | Compromised Copilot or MCP | The Copilot holds at most the freeze-only key; the MCP server signs nothing and can only hand back a queue or proposal link | `freeze_only_key_can_freeze_and_nothing_else`; MCP tests `exposes exactly the read tools plus two request-only write tools`, `queue_transfer signs nothing and always asks for a queued approval`; `mcp:e2e` |
| 20 | Guardian early approval abused | Needs a guardian signature; 2 guardians above $1,000; the Copilot and a pressure warning are shown first | `one_guardian_releases_a_small_transfer_early`, `big_transfer_needs_two_guardians_to_release_early`, `single_guardian_account_can_never_release_big_transfers_early`; Copilot test `every explanation carries the pressure warning` |
| 21 | Thief loosens limits or adds a scheduled payment | Loosening always waits and can be vetoed; only tightening is instant | `tighten_is_instant_loosen_is_refused`, `loosening_cannot_apply_while_frozen`, Kani `a_tightening_never_loosens_anything` |
| 22 | Big naira cash-out under duress | A cash-out is a transfer to the anchor, so a big one waits and can be vetoed | `anchor:e2e` (small cash-out instant; big one queued, then released by guardian approval), `tiers_48h_72h_and_unpriced` |
| 23 | Fake scam-radar reports | Advisory only; reports are weighted and rate-limited; the radar can never block or move funds | `the_radar_has_no_way_to_move_or_block_funds`, `only_real_vetoes_by_real_guardians_of_real_lifeboats_count`, `each_veto_can_be_reported_once`, `an_account_can_file_three_reports_a_day` |
| 24 | Sybil scam-radar reports | Weight by account age, balance and distinct reporters; reports decay; the flagged address can appeal | `a_sybil_swarm_of_fresh_accounts_does_not_flag_anyone`, `weight_needs_age_and_balance`, `one_account_counts_once_per_target`, `reports_decay_to_zero_over_180_days`, `the_flagged_address_can_appeal_and_only_it` |
| 25 | Inheritance triggered while the owner is alive | 180 days of inactivity, then a 30-day wait the owner can veto | `inheritance_needs_180_days_then_30_more`, `owner_activity_voids_inheritance`, `owner_can_veto_inheritance_and_freeze_pauses_it` |
| 26 | Bot holding the freeze-only key is compromised | A freeze can't move funds; the key is opt-in; unfreezing needs the owner plus a guardian, or the owner after 72h | `freeze_only_key_can_freeze_and_nothing_else`, `owner_alone_unfreezes_after_72h_unless_vetoed`; alerts test `freeze refuses accounts that didn't opt in` |
| 27 | Account front-running at deploy | The salt includes the config hash; deploy needs the owner's signature over the config; the app checks the config before funding | `front_running_with_victims_key_and_attackers_config_fails`, `deploys_at_the_predicted_address_with_the_signed_config`; `example:protected` checks the deployed config before funding |
| 28 | Guardian pressured to approve early | Early approval blocked for 24h after a freeze; 2 guardians above $1,000; pressure warning | `early_approval_blocked_24h_after_freeze_or_unfreeze`, `big_transfer_needs_two_guardians_to_release_early` |
| 29 | Forced unfreeze, then a push for early approval | Early approval is blocked for 24h after any freeze *or* unfreeze (enforced by the contract) | `early_approval_blocked_24h_after_freeze_or_unfreeze` |
| 30 | Scheduled payments or inheritance draining a frozen account | Freeze pauses every outflow except rescue | `freeze_blocks_every_exit_except_rescue`, `owner_can_veto_inheritance_and_freeze_pauses_it` |
| 31 | Heir locked out of the vault | The vault has its own inheritance switch, paying only the committed heir | `inherit_now_after_180_days_pays_only_the_heir`, `guardian_alone_claim_waits_30_days_and_owner_can_veto`, `guardian_alone_claim_pays_heir_after_30_days`, `owner_heartbeat_voids_a_claim` |
| 32 | A wallet integration weakens the policy | The policy is enforced in `__check_auth` and the contract, not in the SDK: `protectedSend` only picks between the two doors the contract allows | `example:protected` (big send queues, guardian veto, balance unchanged); `instant_transfer_over_cap_is_refused` |
| 33 | Exchange deposit to a muxed address is lost or misrouted | A `W…` address is the same Lifeboat plus a 64-bit tag; the SAC credits the C-address and emits `to_muxed_id` | `queued_transfer_to_a_muxed_address_keeps_its_memo_id`; SDK test `round-trips and encodes as a muxed contract ScAddress`; `deposit:e2e` |
| 34 | A forged CCTP mint is relayed into someone else's account | The relayer sponsors `mint_and_forward` only when the attested message forwards to a Lifeboat; Circle's attestation is checked on-chain by the MessageTransmitter | relayer tests `sponsors mint_and_forward into a Lifeboat`, `refuses a mint that forwards anywhere else` |
| 35 | Air-gapped response tampered with or mixed in transit | QR parts carry a checksum of the whole response; the ML-DSA signature covers the action, nonce and expiry | SDK tests `parts of two different responses never mix`, `a damaged part fails the checksum`; `airgap:e2e`; `tampered_guardian_signature_traps` |
| 36 | Integer overflow or a panic in the policy math | Every function is total: overflow is reported as a refusal | Kani `usd_value_is_total`, `rescale_is_total`, `elapsed_means_the_delay_has_passed`, `window_total_is_never_negative`; `ring_rejects_negative_and_overflow` |
| 37 | A rogue or coerced guardian "recovers" the account to keys they control | Recovery waits 7 days; the owner cancels it from any device they still have, and the app shows a red "a guardian started a recovery" banner; guardians can't veto a recovery (so a second rogue guardian can't block the real owner either); recovery only changes who signs, never where money goes | `recovery_by_guardian_waits_7_days_owner_can_cancel`; `recovery:e2e` (WrongProposer, TooEarly, owner cancel); `web:e2e` ("old phone cancels recovery" step) |
| 38 | Recovery code swapped in transit (attacker gives the guardian their own key) | The guardian app shows the account and key type before signing, with the pressure warning; the owner's old devices see the pending recovery and the new phone only finishes if its own key is in the proposal | SDK tests `recovery code round-trips…`, `rejects bad codes`; `recovery:e2e` |
| 39 | Archived state "forgets" a freeze or a queued transfer | Archived entries are restored with the same contents (Protocol 23 auto-restore), never recreated; TTLs re-extend on the next write | `archived_state_is_restored_intact_never_reset`, `state_survives_near_expiry_with_ttl_extension` |
| 40 | Deployed contract isn't the published source | Release workflow builds twice and requires identical bytes, attests each Wasm, embeds the commit; testnet contracts were deployed from those files | `release-contracts.yml` run for v0.1.0; `gh attestation verify`; on-chain hash = `SHA256SUMS` (docs/ARCHITECTURE.md → Verified builds) |
| 41 | Someone with the owner's passkey swaps the freeze-only key (e.g. to disable the duress freeze) | Changing the freeze-only key goes through the 48h admin path; guardians are alerted and can veto; the app shows it under "Changes waiting". A recovered phone re-arms duress this way and the app says the freeze isn't active until the change applies | `new_freeze_key_waits_48h_then_replaces_the_old_one`, `freeze_key_change_can_be_vetoed`; `web:e2e` ("recovered phone" step) |
| 42 | Someone tampers with a public exchange-rate source so the app shows a wrong naira figure, to make a big transfer look small | The naira figure is display only: caps and delays use USD priced on-chain by `price-guard`. `GET /fx` takes the median of two independent sources, rejects any rate outside 100–100,000, flags sources more than 5% apart, and falls back to the last good rate (labelled "approx." before any live read) | `services/api/test/fx.test.ts` (6 tests); `web:e2e` checks the home screen shows the API's live rate |
| 43 | We overstate what the demo proves, or deploy different code from the release | `bun run proof` and `/proof` check 21 claims against public sources only: on-chain Wasm sha256 = GitHub's digest of each release asset; the factory's interface; each demo tx's function and balance changes on Horizon; live config, a refused `execute`, and the CCTP mint | `packages/sdk/test/proof.test.ts` (9 tests, including a rescue to a stranger and a veto that moved money, which must fail); `bun run proof` 21/21; `web:e2e` opens `/proof` |

## Formal checks (Kani)

The crate `contracts/policy-proofs` compiles **the same source file** the contract uses, `contracts/lifeboat-common/src/policy.rs`, included by `#[path]`. These proofs are therefore about the shipped code, not a copy of it. Kani checks every input of each harness symbolically. It also checks every arithmetic operation for overflow and makes sure nothing panics.

| Harness | Proves |
|---|---|
| `rolling_cap_is_never_exceeded` | For every time `now` (any u64), every ring whose buckets are stamped within 128 hours either side of `now` (so live, just-expired and future-stamped buckets and the 24h boundary all occur), bucket values and amounts up to 255 units and caps up to 65,535: a spend that succeeds leaves the 24h total ≤ cap and adds exactly that amount; a refused spend changes nothing. These bounds let the SAT solver finish the exact-sum check (a version with every bucket hour fully symbolic ran for hours without an answer). The full i128 range is covered by the next two rows and by the proptest `rolling_ring_never_exceeds_cap`. **Status: not yet completed** (the solver is still running on this harness; the other 8 harnesses pass, and CI runs them) |
| `negative_spend_or_cap_is_refused` | For every ring state (full i128 values) and time: a negative amount or cap is refused and changes nothing |
| `window_total_is_never_negative` | The window total is never negative; corrupt state reads as "cap reached" |
| `delay_tiers_are_monotone_and_bounded` | With valid limits, a bigger amount never waits less; an unknown price waits the longest; every delay is between 1h and 30 days |
| `early_release_guardians_are_monotone` | A bigger amount never needs fewer guardians; an unknown price always needs 2 |
| `a_tightening_never_loosens_anything` | A change accepted as instant tightening is at least as strict for every amount: delays, guardian count and caps |
| `elapsed_means_the_delay_has_passed` | When `elapsed` says yes, the full delay really has passed, and the deadline arithmetic never overflows |
| `usd_value_is_total`, `rescale_is_total` | Pricing math never panics or overflows, and a USD value is never negative |

## Honest limits

- Network transaction signatures are still Ed25519, so this doesn't make Stellar itself post-quantum.
- Queued transfers are visible on-chain.
- An urgent big payment needs a contact or a guardian's approval.
- Duress mode protects funds, not people. Hand over the decoy; don't resist.
- The Copilot is advisory. Its eval set is synthetic: 13 cases written by us, not real incidents.
- The scam radar is advisory and can be wrong. That's why it can't block or move funds.
