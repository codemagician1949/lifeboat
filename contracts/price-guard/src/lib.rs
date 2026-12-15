//! # price-guard
//!
//! Turns "amount of token X" into "USD with 7 decimals", or refuses.
//! Lifeboat treats a refusal as +infinity, so the transfer has to wait.
//!
//! - Each asset has a list of sources: a fixed price (USDC = 1.0), a
//!   Reflector SEP-40 feed, or a RedStone feed.
//! - A source counts only if it answers, is positive, and is fresher than
//!   `max_age` seconds.
//! - With `min_sources` fresh answers or more, the price is their median.
//!   When two or more answers are used, they must agree within
//!   `max_spread_bps`, or the guard refuses.
//! - Assets that aren't configured are refused.
//!
//! The contract has **no admin**. Its configuration is fixed at deploy time.
//! To change it, deploy a new guard and switch the account to it through
//! the account's 48h vetoable admin path. That way nobody can quietly make
//! prices cheap enough to turn big transfers into instant ones.
#![no_std]

use soroban_sdk::{
    contract, contractclient, contractimpl, contracttype, Address, Env, String, Symbol, Vec, U256,
};

/// Output decimals: USD with 7 decimals, like Stellar assets.
pub const USD_DECIMALS: u32 = 7;

#[contracttype]
#[derive(Clone, Debug, PartialEq, Eq)]
pub enum Source {
    /// A fixed USD price per whole token, 7 decimals (USDC = 10_000_000).
    Fixed(i128),
    /// Reflector SEP-40 oracle, asset given by ticker (`Asset::Other`).
    ReflectorSymbol(Address, Symbol),
    /// Reflector SEP-40 oracle, asset given by contract (`Asset::Stellar`).
    ReflectorAsset(Address, Address),
    /// RedStone adapter, feed id (e.g. "XLM"), price decimals (8 on testnet).
    RedStone(Address, String, u32),
}

#[contracttype]
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct AssetConfig {
    /// Token decimals (7 for Stellar Asset Contracts).
    pub decimals: u32,
    pub sources: Vec<Source>,
    /// Fresh answers needed; the guard refuses with fewer.
    pub min_sources: u32,
}

#[contracttype]
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Settings {
    /// A price older than this many seconds is refused.
    pub max_age: u64,
    /// Maximum (max - min) / median, in basis points, across fresh answers.
    pub max_spread_bps: u32,
}

#[contracttype]
#[derive(Clone, Debug, PartialEq, Eq)]
enum Key {
    Settings,
    Asset(Address),
    Assets,
}

// ---- external oracle interfaces --------------------------------------------

/// SEP-40 `Asset`.
#[contracttype]
#[derive(Clone, Debug, PartialEq, Eq)]
pub enum OracleAsset {
    Stellar(Address),
    Other(Symbol),
}

/// SEP-40 `PriceData`.
#[contracttype]
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct PriceData {
    pub price: i128,
    pub timestamp: u64,
}

#[contractclient(name = "Sep40Client")]
pub trait Sep40 {
    fn lastprice(env: Env, asset: OracleAsset) -> Option<PriceData>;
    fn decimals(env: Env) -> u32;
}

/// RedStone `PriceData` (timestamps in milliseconds).
#[contracttype]
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct RedStonePriceData {
    pub package_timestamp: u64,
    pub price: U256,
    pub write_timestamp: u64,
}

#[contractclient(name = "RedStoneClient")]
pub trait RedStone {
    fn read_price_data_for_feed(env: Env, feed_id: String) -> RedStonePriceData;
}

// ---- pure helpers (shared with tests) ---------------------------------------

/// Rescales `value` from `from` to `to` decimals, rounding down.
pub fn rescale(value: i128, from: u32, to: u32) -> Option<i128> {
    if from > 38 || to > 38 {
        return None;
    }
    if from >= to {
        value.checked_div(10i128.checked_pow(from - to)?)
    } else {
        value.checked_mul(10i128.checked_pow(to - from)?)
    }
}

/// Median of a non-empty sorted slice (mean of the two middle values when even).
fn median_sorted(v: &[i128]) -> i128 {
    let n = v.len();
    if n % 2 == 1 {
        v[n / 2]
    } else {
        // (a + b) / 2 without overflow for positive values.
        let (a, b) = (v[n / 2 - 1], v[n / 2]);
        a / 2 + b / 2 + (a % 2 + b % 2) / 2
    }
}

/// Combines fresh prices: `None` if too few, or if they disagree too much.
pub fn combine(prices: &mut [i128], min_sources: u32, max_spread_bps: u32) -> Option<i128> {
    let n = prices.len();
    if n == 0 || (n as u32) < min_sources.max(1) {
        return None;
    }
    prices.sort_unstable();
    let med = median_sorted(prices);
    if med <= 0 {
        return None;
    }
    if n >= 2 {
        let spread = prices[n - 1].checked_sub(prices[0])?;
        // spread / med <= bps / 10_000  <=>  spread * 10_000 <= bps * med
        if spread.checked_mul(10_000)? > (max_spread_bps as i128).checked_mul(med)? {
            return None;
        }
    }
    Some(med)
}

const MAX_SOURCES: usize = 5;

#[contract]
pub struct PriceGuard;

#[contractimpl]
impl PriceGuard {
    /// Fixes the settings and asset list for the guard's whole life.
    pub fn __constructor(env: Env, settings: Settings, assets: Vec<(Address, AssetConfig)>) {
        assert!(settings.max_age > 0, "max_age");
        let mut list = Vec::new(&env);
        for (asset, cfg) in assets.iter() {
            assert!(cfg.decimals <= 18, "decimals");
            assert!(
                !cfg.sources.is_empty() && cfg.sources.len() as usize <= MAX_SOURCES,
                "sources"
            );
            assert!(
                cfg.min_sources >= 1 && cfg.min_sources <= cfg.sources.len(),
                "min_sources"
            );
            env.storage()
                .instance()
                .set(&Key::Asset(asset.clone()), &cfg);
            list.push_back(asset);
        }
        env.storage().instance().set(&Key::Settings, &settings);
        env.storage().instance().set(&Key::Assets, &list);
        env.storage()
            .instance()
            .extend_ttl(17_280 * 90, 17_280 * 120);
    }

    /// USD value (7 decimals) of `amount` base units of `asset`, or `None`
    /// if the guard refuses (unknown asset, stale or missing prices,
    /// divergent oracles, overflow).
    pub fn usd_value(env: Env, asset: Address, amount: i128) -> Option<i128> {
        if amount < 0 {
            return None;
        }
        let cfg: AssetConfig = env.storage().instance().get(&Key::Asset(asset.clone()))?;
        let price = Self::price(env, asset)?;
        let scale = 10i128.checked_pow(cfg.decimals)?;
        amount.checked_mul(price)?.checked_div(scale)
    }

    /// USD price of one whole token (7 decimals), or `None` if refused.
    pub fn price(env: Env, asset: Address) -> Option<i128> {
        env.storage()
            .instance()
            .extend_ttl(17_280 * 90, 17_280 * 120);
        let settings: Settings = env.storage().instance().get(&Key::Settings)?;
        let cfg: AssetConfig = env.storage().instance().get(&Key::Asset(asset))?;
        let mut buf = [0i128; MAX_SOURCES];
        let mut n = 0usize;
        for src in cfg.sources.iter() {
            if n == MAX_SOURCES {
                break;
            }
            if let Some(p) = read_source(&env, &src, settings.max_age) {
                buf[n] = p;
                n += 1;
            }
        }
        combine(&mut buf[..n], cfg.min_sources, settings.max_spread_bps)
    }

    pub fn settings(env: Env) -> Settings {
        env.storage()
            .instance()
            .get(&Key::Settings)
            .expect("settings")
    }

    pub fn assets(env: Env) -> Vec<Address> {
        env.storage()
            .instance()
            .get(&Key::Assets)
            .unwrap_or(Vec::new(&env))
    }

    pub fn asset_config(env: Env, asset: Address) -> Option<AssetConfig> {
        env.storage().instance().get(&Key::Asset(asset))
    }
}

fn fresh(env: &Env, ts: u64, max_age: u64) -> bool {
    let now = env.ledger().timestamp();
    // A timestamp from the future is as suspicious as a stale one.
    ts <= now.saturating_add(60) && now.saturating_sub(ts) <= max_age
}

/// One source's price in USD with 7 decimals, or `None` if it can't be trusted.
fn read_source(env: &Env, src: &Source, max_age: u64) -> Option<i128> {
    let p = match src {
        Source::Fixed(p) => Some(*p),
        Source::ReflectorSymbol(oracle, sym) => {
            read_sep40(env, oracle, OracleAsset::Other(sym.clone()), max_age)
        }
        Source::ReflectorAsset(oracle, a) => {
            read_sep40(env, oracle, OracleAsset::Stellar(a.clone()), max_age)
        }
        Source::RedStone(adapter, feed, decimals) => {
            let c = RedStoneClient::new(env, adapter);
            let d = c.try_read_price_data_for_feed(feed).ok()?.ok()?;
            if !fresh(env, d.package_timestamp / 1000, max_age) {
                return None;
            }
            let raw: i128 = d.price.to_u128()?.try_into().ok()?;
            rescale(raw, *decimals, USD_DECIMALS)
        }
    }?;
    if p > 0 {
        Some(p)
    } else {
        None
    }
}

fn read_sep40(env: &Env, oracle: &Address, asset: OracleAsset, max_age: u64) -> Option<i128> {
    let c = Sep40Client::new(env, oracle);
    let decimals = c.try_decimals().ok()?.ok()?;
    let pd = c.try_lastprice(&asset).ok()?.ok()??;
    if !fresh(env, pd.timestamp, max_age) {
        return None;
    }
    rescale(pd.price, decimals, USD_DECIMALS)
}

#[cfg(test)]
mod test;
