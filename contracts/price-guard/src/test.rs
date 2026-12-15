extern crate std;

use soroban_sdk::{testutils::Ledger, vec, Address, Env, String, Symbol};
use test_utils::{MockRedStone, MockRedStoneClient, MockSep40, MockSep40Client, OracleAsset};

use crate::{combine, rescale, AssetConfig, PriceGuard, PriceGuardClient, Settings, Source};

const USD: i128 = 10_000_000;
const NOW: u64 = 1_800_000_000;

struct Setup {
    env: Env,
    guard: PriceGuardClient<'static>,
    reflector: MockSep40Client<'static>,
    redstone: MockRedStoneClient<'static>,
    usdc: Address,
    xlm: Address,
    xlm2: Address,
    junk: Address,
}

fn setup() -> Setup {
    let env = Env::default();
    env.ledger().set_timestamp(NOW);
    let reflector_id = env.register(MockSep40, (14u32,));
    let redstone_id = env.register(MockRedStone, ());
    let reflector = MockSep40Client::new(&env, &reflector_id);
    let redstone = MockRedStoneClient::new(&env, &redstone_id);
    let usdc = Address::generate(&env);
    let xlm = Address::generate(&env);
    let xlm2 = Address::generate(&env);
    let junk = Address::generate(&env);

    let assets = vec![
        &env,
        (
            usdc.clone(),
            AssetConfig {
                decimals: 7,
                sources: vec![&env, Source::Fixed(USD)],
                min_sources: 1,
            },
        ),
        (
            xlm.clone(),
            AssetConfig {
                decimals: 7,
                sources: vec![
                    &env,
                    Source::ReflectorSymbol(reflector_id.clone(), Symbol::new(&env, "XLM")),
                ],
                min_sources: 1,
            },
        ),
        (
            xlm2.clone(),
            AssetConfig {
                decimals: 7,
                sources: vec![
                    &env,
                    Source::ReflectorSymbol(reflector_id.clone(), Symbol::new(&env, "XLM")),
                    Source::RedStone(redstone_id.clone(), String::from_str(&env, "XLM"), 8),
                ],
                min_sources: 2,
            },
        ),
    ];
    let guard_id = env.register(
        PriceGuard,
        (
            Settings {
                max_age: 600,
                max_spread_bps: 200,
            },
            assets,
        ),
    );
    let guard = PriceGuardClient::new(&env, &guard_id);
    Setup {
        env,
        guard,
        reflector,
        redstone,
        usdc,
        xlm,
        xlm2,
        junk,
    }
}

fn xlm_sym(env: &Env) -> OracleAsset {
    OracleAsset::Other(Symbol::new(env, "XLM"))
}

use soroban_sdk::testutils::Address as _;

#[test]
fn fixed_price_stablecoin() {
    let s = setup();
    assert_eq!(s.guard.usd_value(&s.usdc, &(250 * USD)), Some(250 * USD));
}

#[test]
fn unknown_asset_is_refused() {
    let s = setup();
    assert_eq!(s.guard.usd_value(&s.junk, &1), None);
}

#[test]
fn reflector_price_with_14_decimals() {
    let s = setup();
    // $0.12029723947883 per XLM, as read on testnet.
    s.reflector
        .set_price(&xlm_sym(&s.env), &12_029_723_947_883, &NOW);
    // 1,000 XLM -> $120.29
    assert_eq!(
        s.guard.usd_value(&s.xlm, &(1_000 * USD)),
        Some(1_202_972_000)
    );
}

#[test]
fn stale_price_is_refused() {
    let s = setup();
    s.reflector
        .set_price(&xlm_sym(&s.env), &12_000_000_000_000, &(NOW - 601));
    assert_eq!(s.guard.usd_value(&s.xlm, &USD), None);
    s.reflector
        .set_price(&xlm_sym(&s.env), &12_000_000_000_000, &(NOW - 600));
    assert!(s.guard.usd_value(&s.xlm, &USD).is_some());
}

#[test]
fn future_price_is_refused() {
    let s = setup();
    s.reflector
        .set_price(&xlm_sym(&s.env), &12_000_000_000_000, &(NOW + 3_600));
    assert_eq!(s.guard.usd_value(&s.xlm, &USD), None);
}

#[test]
fn zero_and_negative_prices_are_refused() {
    let s = setup();
    s.reflector.set_price(&xlm_sym(&s.env), &0, &NOW);
    assert_eq!(s.guard.usd_value(&s.xlm, &USD), None);
    s.reflector.set_price(&xlm_sym(&s.env), &-5, &NOW);
    assert_eq!(s.guard.usd_value(&s.xlm, &USD), None);
}

#[test]
fn missing_price_is_refused() {
    let s = setup();
    s.reflector.clear_price(&xlm_sym(&s.env));
    assert_eq!(s.guard.usd_value(&s.xlm, &USD), None);
}

#[test]
fn broken_oracle_is_refused_not_a_crash() {
    let s = setup();
    s.reflector
        .set_price(&xlm_sym(&s.env), &12_000_000_000_000, &NOW);
    s.reflector.set_panic(&true);
    assert_eq!(s.guard.usd_value(&s.xlm, &USD), None);
}

#[test]
fn huge_amount_overflow_is_refused() {
    let s = setup();
    s.reflector
        .set_price(&xlm_sym(&s.env), &12_000_000_000_000, &NOW);
    assert_eq!(s.guard.usd_value(&s.xlm, &i128::MAX), None);
    assert_eq!(s.guard.usd_value(&s.usdc, &-1), None);
}

#[test]
fn two_oracles_agreeing_give_the_median() {
    let s = setup();
    s.reflector
        .set_price(&xlm_sym(&s.env), &12_000_000_000_000, &NOW); // $0.12
    s.redstone
        .set_price(&String::from_str(&s.env, "XLM"), &12_100_000, &(NOW * 1000)); // $0.121
    assert_eq!(s.guard.price(&s.xlm2), Some(1_205_000));
}

#[test]
fn two_oracles_diverging_are_refused() {
    let s = setup();
    s.reflector
        .set_price(&xlm_sym(&s.env), &12_000_000_000_000, &NOW); // $0.12
    s.redstone
        .set_price(&String::from_str(&s.env, "XLM"), &15_000_000, &(NOW * 1000)); // $0.15
    assert_eq!(s.guard.price(&s.xlm2), None);
}

#[test]
fn one_fresh_of_two_required_is_refused() {
    let s = setup();
    s.reflector
        .set_price(&xlm_sym(&s.env), &12_000_000_000_000, &NOW);
    s.redstone.set_price(
        &String::from_str(&s.env, "XLM"),
        &12_000_000,
        &((NOW - 10_000) * 1000),
    );
    assert_eq!(s.guard.price(&s.xlm2), None);
}

#[test]
fn combine_rules() {
    assert_eq!(combine(&mut [], 1, 100), None);
    assert_eq!(combine(&mut [5], 1, 0), Some(5));
    assert_eq!(
        combine(&mut [100, 101, 300], 2, 200),
        None,
        "outlier breaks the spread check"
    );
    assert_eq!(combine(&mut [100, 101, 102], 2, 200), Some(101));
    assert_eq!(combine(&mut [100, 102], 2, 200), Some(101));
    // Arithmetic overflow in the spread check refuses rather than guessing.
    assert_eq!(combine(&mut [i128::MAX, i128::MAX], 2, 10_000), None);
}

#[test]
fn rescale_extremes() {
    assert_eq!(rescale(1, 0, 7), Some(USD));
    assert_eq!(rescale(10i128.pow(18), 18, 7), Some(USD));
    assert_eq!(rescale(i128::MAX, 0, 38), None);
    assert_eq!(rescale(1, 39, 7), None);
}
