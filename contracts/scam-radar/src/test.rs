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

// ---- anonymous reports (Semaphore v4, real proofs from scripts/zk-fixture.ts) --------

use crate::zk_fixture as fx;

fn b32(s: &S, b: &[u8; 32]) -> BytesN<32> {
    BytesN::from_array(&s.env, b)
}

fn join_sig(s: &S, g: &Guardian, account: &Address, c: &BytesN<32>, expiry: u32) -> GuardianSig {
    let d = s
        .env
        .as_contract(&s.radar_id, || join_digest(&s.env, account, c, expiry));
    GuardianSig {
        public_key: g.public_key(&s.env),
        signature: BytesN::from_array(&s.env, &g.sign_digest(&d.to_array())),
        nonce: 0,
        expiry_ledger: expiry,
    }
}

/// An eligible Lifeboat (30 days old, $100) joins with member `i`'s commitment.
fn join_member(s: &S, i: usize) -> Address {
    let a = lifeboat(s, 30 * DAY, 100, &s.target, TransferStatus::Pending);
    let c = b32(s, &fx::MEMBERS[i]);
    assert_eq!(
        s.radar
            .join(&a, &c, &join_sig(s, &s.guardian, &a, &c, 1_000)),
        i as u32
    );
    a
}

fn zk_target(s: &S) -> Address {
    Address::from_str(&s.env, fx::TARGET)
}

/// (depth, root, nullifier, a, b, c) of a fixture proof.
type Proof = (u32, [u8; 32], [u8; 32], [u8; 64], [u8; 128], [u8; 64]);
const P1: Proof = (
    fx::P1_DEPTH,
    fx::P1_ROOT,
    fx::P1_NULLIFIER,
    fx::P1_A,
    fx::P1_B,
    fx::P1_C,
);
const P2: Proof = (
    fx::P2_DEPTH,
    fx::P2_ROOT,
    fx::P2_NULLIFIER,
    fx::P2_A,
    fx::P2_B,
    fx::P2_C,
);
const SOLO: Proof = (
    fx::SOLO_DEPTH,
    fx::SOLO_ROOT,
    fx::SOLO_NULLIFIER,
    fx::SOLO_A,
    fx::SOLO_B,
    fx::SOLO_C,
);

fn report_anon(s: &S, target: &Address, p: &Proof) -> Result<u32, Error> {
    match s.radar.try_report_anon(
        target,
        &p.0,
        &b32(s, &p.1),
        &b32(s, &p.2),
        &BytesN::from_array(&s.env, &p.3),
        &BytesN::from_array(&s.env, &p.4),
        &BytesN::from_array(&s.env, &p.5),
    ) {
        Ok(Ok(w)) => Ok(w),
        Err(Ok(e)) => Err(e),
        other => panic!("unexpected: {other:?}"),
    }
}

#[test]
fn the_contract_hashes_message_and_scope_like_the_sdk() {
    let s = setup();
    let t = zk_target(&s);
    let (m, sc) = s.env.as_contract(&s.radar_id, || anon_signals(&s.env, &t));
    assert_eq!(m.to_array(), fx::MESSAGE_HASH);
    assert_eq!(sc.to_array(), fx::SCOPE_HASH);
}

#[test]
fn the_on_chain_group_root_matches_semaphores_own_tree() {
    let s = setup();
    assert_eq!(s.radar.group().size, 0);
    join_member(&s, 0);
    // A one-member LeanIMT's root is the leaf itself.
    let g = s.radar.group();
    assert_eq!((g.size, g.depth, g.root.to_array()), (1, 0, fx::SOLO_ROOT));
    join_member(&s, 1);
    join_member(&s, 2);
    // Poseidon on-chain == @semaphore-protocol/group off-chain.
    let g = s.radar.group();
    assert_eq!((g.size, g.depth, g.root.to_array()), (3, 2, fx::P1_ROOT));
    let m = s.radar.members(&0, &10);
    assert_eq!(m.len(), 3);
    for (i, c) in fx::MEMBERS.iter().enumerate() {
        assert_eq!(m.get(i as u32).unwrap().to_array(), *c);
    }
    assert_eq!(s.radar.root_size(&b32(&s, &fx::SOLO_ROOT)), Some(1));
    assert_eq!(s.radar.root_size(&b32(&s, &fx::P1_ROOT)), Some(3));
}

#[test]
fn members_report_anonymously_and_their_reports_add_up() {
    let s = setup();
    for i in 0..3 {
        join_member(&s, i);
    }
    let t = zk_target(&s);
    assert_eq!(report_anon(&s, &t, &P1), Ok(ANON_WEIGHT));
    let sc = s.radar.score(&t);
    assert_eq!(
        (sc.score, sc.reporters, sc.anonymous, sc.flagged),
        (ANON_WEIGHT, 1, 1, false)
    );
    assert_eq!(report_anon(&s, &t, &P2), Ok(ANON_WEIGHT));
    let sc = s.radar.score(&t);
    assert_eq!(
        (sc.score, sc.reporters, sc.anonymous),
        (2 * ANON_WEIGHT, 2, 2)
    );
    assert!(!sc.flagged, "two anonymous reports are not enough to flag");
    assert_eq!(
        sc.established, 0,
        "anonymous reports never count as established"
    );
    // A named half-weight veto report tips it over one full report.
    let a = lifeboat(&s, 45 * DAY, 500, &t, TransferStatus::Vetoed);
    assert_eq!(s.radar.report(&a, &1, &sig(&s, &a)), FULL / 2);
    let sc = s.radar.score(&t);
    assert!(sc.flagged);
    assert_eq!((sc.reporters, sc.anonymous), (3, 2));
    assert_eq!(s.radar.anon_reports(&t).len(), 2);
}

#[test]
fn a_member_reports_an_address_only_once_even_through_an_older_root() {
    let s = setup();
    for i in 0..3 {
        join_member(&s, i);
    }
    let t = zk_target(&s);
    report_anon(&s, &t, &P1).unwrap();
    assert_eq!(report_anon(&s, &t, &P1), Err(Error::NullifierUsed));
    // Same member, valid proof against the one-member root: same nullifier.
    assert_eq!(fx::SOLO_NULLIFIER, fx::P1_NULLIFIER);
    assert_eq!(report_anon(&s, &t, &SOLO), Err(Error::NullifierUsed));
}

#[test]
fn an_older_root_is_still_accepted() {
    let s = setup();
    for i in 0..3 {
        join_member(&s, i);
    }
    // Proved when member 0 was alone; the group has grown since.
    assert_eq!(report_anon(&s, &zk_target(&s), &SOLO), Ok(ANON_WEIGHT));
}

#[test]
fn a_proof_is_bound_to_its_target_root_and_signals() {
    let s = setup();
    let t = zk_target(&s);
    // No group yet: its root is unknown.
    assert_eq!(report_anon(&s, &t, &P1), Err(Error::UnknownRoot));
    for i in 0..3 {
        join_member(&s, i);
    }
    // Reused to report a different address.
    let other = Address::from_str(&s.env, fx::OTHER);
    assert_eq!(report_anon(&s, &other, &P1), Err(Error::InvalidProof));
    // Swapped nullifier (to dodge the once-per-address rule).
    let mut p = P1;
    p.2 = fx::P2_NULLIFIER;
    assert_eq!(report_anon(&s, &t, &p), Err(Error::InvalidProof));
    // Tampered proof points (still valid curve points).
    let mut p = P1;
    p.3 = fx::P1_C;
    assert_eq!(report_anon(&s, &t, &p), Err(Error::InvalidProof));
    let mut p = P1;
    p.4 = fx::P2_B;
    assert_eq!(report_anon(&s, &t, &p), Err(Error::InvalidProof));
    // Checked against another depth's verification key.
    let mut p = P1;
    p.0 = 3;
    assert_eq!(report_anon(&s, &t, &p), Err(Error::InvalidProof));
    let mut p = P1;
    p.0 = 0;
    assert_eq!(report_anon(&s, &t, &p), Err(Error::BadDepth));
    p.0 = ZK_MAX_DEPTH + 1;
    assert_eq!(report_anon(&s, &t, &p), Err(Error::BadDepth));
    // A nullifier >= r would be a second encoding of the same value.
    let mut p = P1;
    p.2 = [0xff; 32];
    assert_eq!(report_anon(&s, &t, &p), Err(Error::NonCanonical));
    // Nothing above was recorded; the honest proof still works.
    assert_eq!(s.radar.score(&t).reporters, 0);
    assert_eq!(report_anon(&s, &t, &P1), Ok(ANON_WEIGHT));
}

#[test]
fn verify_anon_is_a_stateless_check() {
    let s = setup();
    let t = zk_target(&s);
    let v = |p: &Proof, t: &Address| {
        s.radar.verify_anon(
            t,
            &p.0,
            &b32(&s, &p.1),
            &b32(&s, &p.2),
            &BytesN::from_array(&s.env, &p.3),
            &BytesN::from_array(&s.env, &p.4),
            &BytesN::from_array(&s.env, &p.5),
        )
    };
    // No group on-chain: the proof itself is still valid.
    assert!(v(&P1, &t));
    assert!(v(&SOLO, &t));
    assert!(!v(&P1, &Address::from_str(&s.env, fx::OTHER)));
    assert_eq!(s.radar.score(&t).reporters, 0, "records nothing");
}

#[test]
fn only_a_guardian_of_an_established_lifeboat_can_join_once() {
    let s = setup();
    let c = |i: usize| b32(&s, &fx::MEMBERS[i]);
    let try_join = |a: &Address, cm: &BytesN<32>, g: &Guardian, exp: u32| {
        s.radar.try_join(a, cm, &join_sig(&s, g, a, cm, exp))
    };
    // Too new, or too poor.
    let young = lifeboat(&s, 3 * DAY, 1_000, &s.target, TransferStatus::Pending);
    assert_eq!(
        try_join(&young, &c(0), &s.guardian, 1_000),
        Err(Ok(Error::NotEligible))
    );
    let poor = lifeboat(&s, 300 * DAY, 10, &s.target, TransferStatus::Pending);
    assert_eq!(
        try_join(&poor, &c(0), &s.guardian, 1_000),
        Err(Ok(Error::NotEligible))
    );
    // Not a Lifeboat at all.
    let stranger = s.env.register(MockAccount, ());
    assert_eq!(
        try_join(&stranger, &c(0), &s.guardian, 1_000),
        Err(Ok(Error::NotALifeboat))
    );
    let a = lifeboat(&s, 30 * DAY, 100, &s.target, TransferStatus::Pending);
    // Not this account's guardian; an expired signature.
    let mallory = Guardian::from_seed([9; 32]);
    assert_eq!(
        try_join(&a, &c(0), &mallory, 1_000),
        Err(Ok(Error::UnknownGuardian))
    );
    assert_eq!(
        try_join(&a, &c(0), &s.guardian, 99),
        Err(Ok(Error::SignatureExpired))
    );
    // Junk commitments.
    let zero = b32(&s, &[0; 32]);
    assert_eq!(
        try_join(&a, &zero, &s.guardian, 1_000),
        Err(Ok(Error::NonCanonical))
    );
    let big = b32(&s, &[0xff; 32]);
    assert_eq!(
        try_join(&a, &big, &s.guardian, 1_000),
        Err(Ok(Error::NonCanonical))
    );
    // Joins once.
    assert_eq!(try_join(&a, &c(0), &s.guardian, 1_000), Ok(Ok(0)));
    assert_eq!(
        try_join(&a, &c(1), &s.guardian, 1_000),
        Err(Ok(Error::AlreadyJoined))
    );
    // Another account can't reuse the commitment.
    let b = lifeboat(&s, 30 * DAY, 100, &s.target, TransferStatus::Pending);
    assert_eq!(
        try_join(&b, &c(0), &s.guardian, 1_000),
        Err(Ok(Error::CommitmentTaken))
    );
    assert_eq!(s.radar.group().size, 1);
}

#[test]
#[should_panic]
fn a_forged_join_signature_traps() {
    let s = setup();
    let a = lifeboat(&s, 30 * DAY, 100, &s.target, TransferStatus::Pending);
    let c = b32(&s, &fx::MEMBERS[0]);
    let mut sg = join_sig(&s, &s.guardian, &a, &c, 1_000);
    // Signed for a different commitment.
    let other = b32(&s, &fx::MEMBERS[1]);
    sg.signature = join_sig(&s, &s.guardian, &a, &other, 1_000).signature;
    s.radar.join(&a, &c, &sg);
}

#[test]
fn anonymous_reports_fade_after_180_days() {
    let s = setup();
    for i in 0..3 {
        join_member(&s, i);
    }
    let t = zk_target(&s);
    report_anon(&s, &t, &P1).unwrap();
    s.env.ledger().set_timestamp(T0 + 90 * DAY);
    assert_eq!(s.radar.score(&t).score, ANON_WEIGHT / 2);
    s.env.ledger().set_timestamp(T0 + 180 * DAY);
    let sc = s.radar.score(&t);
    assert_eq!((sc.score, sc.reporters, sc.anonymous), (0, 0, 0));
}

#[test]
fn anonymous_report_cost() {
    let s = setup();
    for i in 0..3 {
        join_member(&s, i);
    }
    let t = zk_target(&s);
    s.env.cost_estimate().budget().reset_default();
    report_anon(&s, &t, &P1).unwrap();
    let cpu = s.env.cost_estimate().budget().cpu_instruction_cost();
    let mem = s.env.cost_estimate().budget().memory_bytes_cost();
    std::println!("report_anon: {cpu} cpu instructions, {mem} bytes");
    s.env.cost_estimate().budget().reset_default();
    let a = lifeboat(&s, 30 * DAY, 100, &s.target, TransferStatus::Pending);
    let c = b32(&s, &[1; 32]);
    let sg = join_sig(&s, &s.guardian, &a, &c, 1_000);
    s.env.cost_estimate().budget().reset_default();
    s.radar.join(&a, &c, &sg);
    let jcpu = s.env.cost_estimate().budget().cpu_instruction_cost();
    std::println!("join (4th member): {jcpu} cpu instructions");
    assert!(cpu < 100_000_000 && jcpu < 100_000_000);
}
