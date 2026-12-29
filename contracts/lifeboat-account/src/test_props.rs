//! Property tests: random action sequences against the real
//! contract, checking the invariants after every step.
//!
//! (a) Money only leaves to owner-chosen destinations: the queued recipient,
//!     the instant recipient the owner signed for, the committed vault.
//! (b) Each rolling 24h bucket stays within its own cap.
//! (c) Guardian actions never pick a destination or amount: veto pays
//!     nobody, rescue pays only the vault, early approval pays exactly the
//!     owner-created transfer.
//! (d) Admin changes never apply before their delay or after a veto.
extern crate std;

use proptest::prelude::*;
use soroban_sdk::{testutils::Address as _, token::TokenClient, vec, Address};
use std::vec::Vec as StdVec;

use crate::policy::{DAY, HOUR, USD};
use crate::test::Setup;
use crate::types::*;

#[derive(Clone, Debug)]
enum Act {
    /// Owner signs an instant transfer of `usd` dollars to recipient `r`.
    Instant {
        usd: u32,
        r: usize,
    },
    /// Owner queues `usd` dollars to recipient `r`.
    Queue {
        usd: u32,
        r: usize,
    },
    Execute(usize),
    Cancel(usize),
    Veto(usize),
    Approve(usize),
    Advance(u32),
    Freeze,
    Unfreeze,
    Rescue,
}

fn act() -> impl Strategy<Value = Act> {
    prop_oneof![
        8 => (1u32..150, 0usize..3).prop_map(|(usd, r)| Act::Instant { usd, r }),
        8 => (1u32..20_000, 0usize..3).prop_map(|(usd, r)| Act::Queue { usd, r }),
        6 => (0usize..6).prop_map(Act::Execute),
        2 => (0usize..6).prop_map(Act::Cancel),
        2 => (0usize..6).prop_map(Act::Veto),
        3 => (0usize..6).prop_map(Act::Approve),
        8 => (1u32..(3 * DAY as u32)).prop_map(Act::Advance),
        2 => Just(Act::Freeze),
        2 => Just(Act::Unfreeze),
        1 => Just(Act::Rescue),
    ]
}

/// Exits the model allows, by destination.
struct Model {
    recipients: [Address; 3],
    /// Accepted instant spends: (timestamp, usd).
    instant_log: StdVec<(u64, i128)>,
    /// Queued ids in creation order with (recipient index, amount).
    queued: StdVec<(u64, usize, i128)>,
    /// Expected balance of each recipient and the vault.
    expect_r: [i128; 3],
    expect_vault: i128,
}

fn window_sum(log: &[(u64, i128)], now: u64) -> i128 {
    let h = now / HOUR;
    log.iter()
        .filter(|(t, _)| h - t / HOUR < crate::policy::BUCKETS as u64)
        .map(|(_, u)| u)
        .sum()
}

/// Spends accepted in the exact 24 hours ending at `now`: (now - 24h, now].
fn exact_24h_sum(log: &[(u64, i128)], now: u64) -> i128 {
    log.iter()
        .filter(|(t, _)| now - t < DAY)
        .map(|(_, u)| u)
        .sum()
}

/// Random cases per invariant: 48 by default, so `cargo test` stays quick.
/// For a deep run, set `LIFEBOAT_PROPTEST_CASES`, e.g.
/// `LIFEBOAT_PROPTEST_CASES=10000 cargo test -p lifeboat-account --release props`.
fn cases() -> u32 {
    std::env::var("LIFEBOAT_PROPTEST_CASES")
        .ok()
        .and_then(|v| v.parse().ok())
        .unwrap_or(48)
}

proptest! {
    #![proptest_config(ProptestConfig { cases: cases(), max_shrink_iters: 64, ..ProptestConfig::default() })]

    #[test]
    fn money_only_leaves_to_owner_chosen_destinations(actions in prop::collection::vec(act(), 1..30)) {
        let s = Setup::new(2);
        let tok = TokenClient::new(&s.env, &s.usdc);
        let mut m = Model {
            recipients: [Address::generate(&s.env), Address::generate(&s.env), Address::generate(&s.env)],
            instant_log: StdVec::new(),
            queued: StdVec::new(),
            expect_r: [0; 3],
            expect_vault: 0,
        };
        let start = s.bal(&s.usdc, &s.id);

        for a in actions {
            match a {
                Act::Instant { usd, r } => {
                    let amount = usd as i128 * USD;
                    let to = m.recipients[r].clone();
                    if s.check(vec![&s.env, s.transfer_ctx(&s.usdc, &to, amount)]).is_ok() {
                        // __check_auth approved: the token moves the funds (if the
                        // balance allows; otherwise the real tx would fail as a whole).
                        if tok.mock_all_auths().try_transfer(&s.id, &to, &amount).is_ok() {
                            m.expect_r[r] += amount;
                            m.instant_log.push((s.env.ledger().timestamp(), amount));
                        }
                    }
                }
                Act::Queue { usd, r } => {
                    let amount = usd as i128 * USD;
                    if let Ok(Ok(id)) = s.acct.mock_all_auths().try_queue(&s.usdc, &m.recipients[r], &amount) {
                        m.queued.push((id, r, amount));
                    }
                }
                Act::Execute(i) => {
                    if let Some(&(id, r, amount)) = m.queued.get(i) {
                        if s.acct.try_execute(&id).is_ok() {
                            m.expect_r[r] += amount;
                        }
                    }
                }
                Act::Cancel(i) => {
                    if let Some(&(id, _, _)) = m.queued.get(i) {
                        let _ = s.acct.mock_all_auths().try_cancel(&id);
                    }
                }
                Act::Veto(i) => {
                    if let Some(&(id, _, _)) = m.queued.get(i) {
                        let _ = s.acct.try_veto(&id, &s.gsig(0, GuardianAction::Veto(id)));
                    }
                }
                Act::Approve(i) => {
                    if let Some(&(id, r, amount)) = m.queued.get(i) {
                        let sigs = vec![&s.env, s.gsig(0, GuardianAction::Approve(id)), s.gsig(1, GuardianAction::Approve(id))];
                        if s.acct.try_guardian_approve(&id, &sigs).is_ok() {
                            m.expect_r[r] += amount; // exactly the owner-created transfer
                        }
                    }
                }
                Act::Advance(secs) => s.advance(secs as u64),
                Act::Freeze => {
                    let _ = s.acct.mock_all_auths().try_freeze(&FreezeAuth::Owner);
                }
                Act::Unfreeze => {
                    let _ = s.acct.mock_all_auths().try_unfreeze(&s.gsig(0, GuardianAction::Unfreeze));
                }
                Act::Rescue => {
                    let before = s.bal(&s.usdc, &s.id);
                    let assets = vec![&s.env, s.usdc.clone()];
                    if s.acct.try_rescue(&s.gsig(0, GuardianAction::Rescue(assets.clone())), &assets).is_ok() {
                        m.expect_vault += before;
                    }
                }
            }

            // (a) + (c): every destination holds exactly what the model allows,
            // and the account lost exactly the sum of allowed exits.
            for (i, r) in m.recipients.iter().enumerate() {
                prop_assert_eq!(s.bal(&s.usdc, r), m.expect_r[i]);
            }
            prop_assert_eq!(s.bal(&s.usdc, &s.vault), m.expect_vault);
            let out: i128 = m.expect_r.iter().sum::<i128>() + m.expect_vault;
            prop_assert_eq!(s.bal(&s.usdc, &s.id), start - out);

            // (b): instant spends to non-contacts never exceed the cap in any window.
            let now = s.env.ledger().timestamp();
            prop_assert!(window_sum(&m.instant_log, now) <= 100 * USD);
            prop_assert!(s.acct.spent_24h().0 <= 100 * USD);
        }
    }

    #[test]
    fn admin_changes_never_apply_early_or_after_veto(
        steps in prop::collection::vec((0u32..(3 * DAY as u32), any::<bool>()), 1..8)
    ) {
        let s = Setup::new(1);
        let new_vault = Address::generate(&s.env);
        let id = s.acct.mock_all_auths().propose(&AdminChange::SetVault(new_vault.clone()));
        let created = s.env.ledger().timestamp();
        let mut vetoed = false;
        for (secs, veto) in steps {
            s.advance(secs as u64);
            if veto && !vetoed {
                vetoed = s.acct.try_veto_proposal(&id, &s.gsig(0, GuardianAction::VetoAdmin(id))).is_ok();
            }
            let applied = s.acct.try_apply(&id, &None).is_ok();
            let now = s.env.ledger().timestamp();
            if applied {
                // (d) never before the 48h delay, never after a veto.
                prop_assert!(now >= created + 2 * DAY);
                prop_assert!(!vetoed);
                prop_assert_eq!(s.acct.config().vault, new_vault.clone());
                break;
            } else {
                prop_assert_eq!(s.acct.config().vault, s.vault.clone());
            }
        }
    }

    #[test]
    fn rolling_ring_never_exceeds_cap(spends in prop::collection::vec((0u64..(2 * DAY), 0i128..(80 * USD)), 1..200)) {
        let cap = 100 * USD;
        let mut ring = crate::policy::Ring::new();
        let mut t = 10 * DAY;
        let mut log: StdVec<(u64, i128)> = StdVec::new();
        for (dt, usd) in spends {
            t += dt / 50;
            if ring.try_spend(t, usd, cap) {
                log.push((t, usd));
            }
            prop_assert!(ring.total(t) <= cap);
            prop_assert_eq!(ring.total(t), window_sum(&log, t));
            // The guarantee users are told: no exact 24-hour period holds more than the cap.
            prop_assert!(exact_24h_sum(&log, t) <= cap);
        }
    }
}
