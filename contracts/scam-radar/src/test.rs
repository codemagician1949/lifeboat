extern crate std;

use crate::*;
use lifeboat_common::{
    policy::DEFAULT_LIMITS,
    types::{Config, GuardianSig, Limits, OwnerKey, PendingTransfer, TransferStatus},
};
use price_guard_mock::{MockGuard, MockGuardClient};
use soroban_sdk::{
    contract, contractimpl, contracttype,
    testutils::{Address as _, Ledger},
    vec, Address, Env, String,
};
use test_utils::Guardian;

// ---- mocks: a Lifeboat account, the factory registry and a price guard ----------

#[contracttype]
enum MK {
    Cfg,
    T(u64),
    Born(Address),
}

#[contract]
pub struct MockAccount;
#[contractimpl]
impl MockAccount {
    pub fn set(e: Env, cfg: Config, t: PendingTransfer) {
        e.storage().instance().set(&MK::Cfg, &cfg);
        e.storage().instance().set(&MK::T(t.id), &t);
    }
    pub fn config(e: Env) -> Config {
        e.storage().instance().get(&MK::Cfg).unwrap()
    }
    pub fn get_transfer(e: Env, id: u64) -> Option<PendingTransfer> {
        e.storage().instance().get(&MK::T(id))
    }
}

#[contract]
pub struct MockFactory;
#[contractimpl]
impl MockFactory {
    pub fn born(e: Env, a: Address, t: u64) {
        e.storage().instance().set(&MK::Born(a), &t);
    }
    pub fn deployed_at(e: Env, a: Address) -> Option<u64> {
        e.storage().instance().get(&MK::Born(a))
    }
}

mod price_guard_mock {
    use soroban_sdk::{contract, contractimpl, Address, Env};
    /// 1 token unit (7 decimals) = $1.
    #[contract]
    pub struct MockGuard;
    #[contractimpl]
    impl MockGuard {
        pub fn usd_value(_e: Env, _asset: Address, amount: i128) -> Option<i128> {
            Some(amount)
        }
    }
}

const T0: u64 = 1_000_000_000;

struct S {
    env: Env,
    radar: ScamRadarClient<'static>,
    radar_id: Address,
    factory: MockFactoryClient<'static>,
    usdc: Address,
    guardian: Guardian,
    target: Address,
}

fn setup() -> S {
    let env = Env::default();
    env.cost_estimate().budget().reset_unlimited();
    env.ledger().set_timestamp(T0);
    env.ledger().set_sequence_number(100);
    let factory = env.register(MockFactory, ());
    let guard = env.register(MockGuard, ());
    let _ = MockGuardClient::new(&env, &guard);
    let usdc = env
        .register_stellar_asset_contract_v2(Address::generate(&env))
        .address();
    let radar_id = env.register(
        ScamRadar,
        (RadarConfig {
            factory: factory.clone(),
            price_guard: guard,
            assets: vec![&env, usdc.clone()],
        },),
    );
    S {
        radar: ScamRadarClient::new(&env, &radar_id),
        factory: MockFactoryClient::new(&env, &factory),
        radar_id,
        usdc,
        guardian: Guardian::from_seed([7; 32]),
        target: Address::generate(&env),
        env,
    }
}

/// A Lifeboat deployed `age` seconds ago, holding `usd` dollars, whose
/// transfer #1 to `to` has `status`.
fn lifeboat(s: &S, age: u64, usd: i128, to: &Address, status: TransferStatus) -> Address {
    let a = s.env.register(MockAccount, ());
    s.factory.born(&a, &(s.env.ledger().timestamp() - age));
    if usd > 0 {
        s.env.mock_all_auths();
        soroban_sdk::token::StellarAssetClient::new(&s.env, &s.usdc).mint(&a, &(usd * 10_000_000));
    }
    let cfg = Config {
        owners: vec![
            &s.env,
            OwnerKey::Ed25519(BytesN::from_array(&s.env, &[1; 32])),
        ],
        guardians: vec![&s.env, s.guardian.key_hash(&s.env)],
        freeze_key: None,
        vault: Address::generate(&s.env),
        heir: None,
        price_guard: Address::generate(&s.env),
        limits: Limits::from_p(&DEFAULT_LIMITS),
    };
    let t = PendingTransfer {
        id: 1,
        asset: s.usdc.clone(),
        to: to.clone(),
        amount: 50,
        usd: Some(50),
        created_at: 0,
        executable_after: 0,
        expires_at: 0,
        status,
    };
    MockAccountClient::new(&s.env, &a).set(&cfg, &t);
    a
}

fn sig_by(s: &S, g: &Guardian, account: &Address, id: u64, expiry: u32) -> GuardianSig {
    let d = s
        .env
        .as_contract(&s.radar_id, || report_digest(&s.env, account, id, expiry));
    GuardianSig {
        public_key: g.public_key(&s.env),
        signature: BytesN::from_array(&s.env, &g.sign_digest(&d.to_array())),
        nonce: 0,
        expiry_ledger: expiry,
    }
}
fn sig(s: &S, account: &Address) -> GuardianSig {
    sig_by(s, &s.guardian, account, 1, 1_000)
}

// ---- pure weight math -------------------------------------------------------------

#[test]
fn weight_needs_age_and_balance() {
    assert_eq!(weight(0, 1_000 * USD), 0);
    assert_eq!(
        weight(6 * DAY, 1_000 * USD),
        0,
        "under 7 days counts for nothing"
    );
    assert_eq!(
        weight(400 * DAY, 0),
        0,
        "an empty account counts for nothing"
    );
    assert_eq!(weight(90 * DAY, 500 * USD), FULL);
    assert_eq!(weight(900 * DAY, 50_000 * USD), FULL, "capped");
    assert_eq!(weight(45 * DAY, 500 * USD), FULL / 2);
    assert_eq!(weight(90 * DAY, 5 * USD), FULL / 100);
}

#[test]
fn reports_decay_to_zero_over_180_days() {
    assert_eq!(decayed(FULL, 0), FULL);
    assert_eq!(decayed(FULL, 90 * DAY), FULL / 2);
    assert_eq!(decayed(FULL, 180 * DAY), 0);
    assert_eq!(decayed(FULL, u64::MAX), 0);
}

// ---- reporting ----------------------------------------------------------------------

#[test]
fn an_established_lifeboats_veto_flags_the_recipient() {
    let s = setup();
    let a = lifeboat(&s, 120 * DAY, 800, &s.target, TransferStatus::Vetoed);
    assert_eq!(s.radar.report(&a, &1, &sig(&s, &a)), FULL);
    let sc = s.radar.score(&s.target);
    assert!(sc.flagged);
    assert_eq!((sc.score, sc.reporters, sc.established), (FULL, 1, 1));
    assert_eq!(s.radar.reports(&s.target).len(), 1);
}

#[test]
fn only_real_vetoes_by_real_guardians_of_real_lifeboats_count() {
    let s = setup();
    // Not deployed by the factory.
    let stranger = s.env.register(MockAccount, ());
    assert_eq!(
        s.radar.try_report(&stranger, &1, &sig(&s, &stranger)),
        Err(Ok(Error::NotALifeboat))
    );
    // A transfer that wasn't vetoed.
    let pending = lifeboat(&s, 120 * DAY, 800, &s.target, TransferStatus::Pending);
    assert_eq!(
        s.radar.try_report(&pending, &1, &sig(&s, &pending)),
        Err(Ok(Error::NotVetoed))
    );
    let executed = lifeboat(&s, 120 * DAY, 800, &s.target, TransferStatus::Executed);
    assert_eq!(
        s.radar.try_report(&executed, &1, &sig(&s, &executed)),
        Err(Ok(Error::NotVetoed))
    );
    // No such transfer.
    let a = lifeboat(&s, 120 * DAY, 800, &s.target, TransferStatus::Vetoed);
    assert_eq!(
        s.radar
            .try_report(&a, &9, &sig_by(&s, &s.guardian, &a, 9, 1_000)),
        Err(Ok(Error::NoSuchTransfer))
    );
    // A key that isn't this account's guardian.
    let other = Guardian::from_seed([8; 32]);
    assert_eq!(
        s.radar
            .try_report(&a, &1, &sig_by(&s, &other, &a, 1, 1_000)),
        Err(Ok(Error::UnknownGuardian))
    );
    // Expired signature.
    assert_eq!(
        s.radar
            .try_report(&a, &1, &sig_by(&s, &s.guardian, &a, 1, 99)),
        Err(Ok(Error::SignatureExpired))
    );
    assert!(!s.radar.score(&s.target).flagged);
}

#[test]
fn a_forged_signature_traps() {
    let s = setup();
    let a = lifeboat(&s, 120 * DAY, 800, &s.target, TransferStatus::Vetoed);
    // Signed for a different transfer id: the digest doesn't match.
    let mut bad = sig_by(&s, &s.guardian, &a, 2, 1_000);
    bad.expiry_ledger = 1_000;
    assert!(s.radar.try_report(&a, &1, &bad).is_err());
    assert_eq!(s.radar.score(&s.target).reporters, 0);
}

#[test]
fn each_veto_can_be_reported_once() {
    let s = setup();
    let a = lifeboat(&s, 120 * DAY, 800, &s.target, TransferStatus::Vetoed);
    s.radar.report(&a, &1, &sig(&s, &a));
    assert_eq!(
        s.radar.try_report(&a, &1, &sig(&s, &a)),
        Err(Ok(Error::AlreadyReported))
    );
}

#[test]
fn a_sybil_swarm_of_fresh_accounts_does_not_flag_anyone() {
    let s = setup();
    for _ in 0..20 {
        let a = lifeboat(&s, 2 * DAY, 10_000, &s.target, TransferStatus::Vetoed);
        assert_eq!(s.radar.report(&a, &1, &sig(&s, &a)), 0);
    }
    // Old but empty accounts don't help either.
    for _ in 0..10 {
        let a = lifeboat(&s, 400 * DAY, 0, &s.target, TransferStatus::Vetoed);
        assert_eq!(s.radar.report(&a, &1, &sig(&s, &a)), 0);
    }
    let sc = s.radar.score(&s.target);
    assert_eq!((sc.score, sc.established, sc.flagged), (0, 0, false));
}

#[test]
fn two_half_weight_reporters_flag_together() {
    let s = setup();
    for _ in 0..2 {
        let a = lifeboat(&s, 45 * DAY, 500, &s.target, TransferStatus::Vetoed);
        assert_eq!(s.radar.report(&a, &1, &sig(&s, &a)), FULL / 2);
    }
    let sc = s.radar.score(&s.target);
    assert!(sc.flagged);
    assert_eq!((sc.reporters, sc.established), (2, 2));
}

#[test]
fn one_account_counts_once_per_target() {
    let s = setup();
    let a = lifeboat(&s, 45 * DAY, 500, &s.target, TransferStatus::Vetoed);
    s.radar.report(&a, &1, &sig(&s, &a));
    // A second vetoed transfer from the same account to the same target.
    let mut t = MockAccountClient::new(&s.env, &a).get_transfer(&1).unwrap();
    t.id = 2;
    MockAccountClient::new(&s.env, &a).set(&MockAccountClient::new(&s.env, &a).config(), &t);
    s.radar
        .report(&a, &2, &sig_by(&s, &s.guardian, &a, 2, 1_000));
    let sc = s.radar.score(&s.target);
    assert_eq!((sc.reporters, sc.score, sc.flagged), (1, FULL / 2, false));
}

#[test]
fn an_account_can_file_three_reports_a_day() {
    let s = setup();
    let a = lifeboat(&s, 120 * DAY, 800, &s.target, TransferStatus::Vetoed);
    let acct = MockAccountClient::new(&s.env, &a);
    let cfg = acct.config();
    for id in 1..=4u64 {
        let t = PendingTransfer {
            id,
            to: Address::generate(&s.env),
            ..acct.get_transfer(&1).unwrap()
        };
        acct.set(&cfg, &t);
    }
    for id in 1..=3u64 {
        s.radar
            .report(&a, &id, &sig_by(&s, &s.guardian, &a, id, 1_000));
    }
    assert_eq!(
        s.radar
            .try_report(&a, &4, &sig_by(&s, &s.guardian, &a, 4, 1_000)),
        Err(Ok(Error::RateLimited))
    );
    s.env.ledger().set_timestamp(T0 + DAY);
    s.radar
        .report(&a, &4, &sig_by(&s, &s.guardian, &a, 4, 1_000));
}

#[test]
fn flags_fade_after_180_days() {
    let s = setup();
    let a = lifeboat(&s, 120 * DAY, 800, &s.target, TransferStatus::Vetoed);
    s.radar.report(&a, &1, &sig(&s, &a));
    s.env.ledger().set_timestamp(T0 + 90 * DAY);
    let sc = s.radar.score(&s.target);
    assert_eq!((sc.score, sc.flagged), (FULL / 2, false));
    s.env.ledger().set_timestamp(T0 + 180 * DAY);
    let sc = s.radar.score(&s.target);
    assert_eq!((sc.score, sc.reporters), (0, 0));
}

#[test]
fn the_flagged_address_can_appeal_and_only_it() {
    let s = setup();
    let a = lifeboat(&s, 120 * DAY, 800, &s.target, TransferStatus::Vetoed);
    s.radar.report(&a, &1, &sig(&s, &a));
    let text = String::from_str(
        &s.env,
        "We are Bola Foods Ltd, a registered merchant. Call +234 800 000 0000.",
    );
    // Without the target's authorization the appeal fails.
    s.env.set_auths(&[]);
    assert!(s.radar.try_appeal(&s.target, &text).is_err());
    s.env.mock_all_auths();
    s.radar.appeal(&s.target, &text);
    let sc = s.radar.score(&s.target);
    assert_eq!(sc.appeal, Some(text));
    assert!(
        sc.flagged,
        "an appeal is shown next to the warning; it doesn't erase reports"
    );
    let long = String::from_str(&s.env, &"x".repeat(281));
    assert_eq!(
        s.radar.try_appeal(&s.target, &long),
        Err(Ok(Error::AppealTooLong))
    );
}

#[test]
fn the_radar_has_no_way_to_move_or_block_funds() {
    // The contract's whole public surface: none of these touch a token
    // transfer or an account's admin functions.
    let s = setup();
    let cfg = s.radar.config();
    assert_eq!(cfg.assets.len(), 1);
    // Reporting reads the account and calls nothing that changes it.
    let a = lifeboat(&s, 120 * DAY, 800, &s.target, TransferStatus::Vetoed);
    let before = soroban_sdk::token::TokenClient::new(&s.env, &s.usdc).balance(&a);
    s.radar.report(&a, &1, &sig(&s, &a));
    assert_eq!(
        soroban_sdk::token::TokenClient::new(&s.env, &s.usdc).balance(&a),
        before
    );
}
