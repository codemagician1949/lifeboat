//! # scam-radar
//!
//! "Every veto protects everyone." When a guardian vetoes a transfer and
//! marks the recipient as a scam, the recipient address is reported here,
//! in plain form (it's a public address, so hashing would hide nothing).
//! Every Lifeboat's Copilot then warns about transfers to it.
//!
//! **Advisory only.** This contract holds no funds and no account ever
//! calls it to decide anything: it can never block or move money.
//!
//! Sybil resistance (one person can make many Lifeboats and be their own
//! guardian, so a per-reporter rate limit alone isn't enough):
//! - A report needs a **real veto**: the transfer must have status `Vetoed`
//!   on a Lifeboat deployed by the configured factory, and a guardian of
//!   that account must sign the report with ML-DSA-65. Each veto can be
//!   reported once.
//! - Each report is **weighted by the reporting account's age and balance**
//!   (`weight`): under 7 days old or empty counts for nothing; full weight
//!   needs 90 days and $500.
//! - One report per account per target counts (**distinct reporters**), and
//!   each account may file at most 3 reports a day.
//! - Reports **decay** linearly to zero over 180 days.
//! - The flagged address can file an **appeal**, shown next to the warning.
#![no_std]

use lifeboat_common::types::{Config, GuardianSig, PendingTransfer, TransferStatus};
use soroban_sdk::{
    contract, contractclient, contracterror, contractevent, contractimpl, contracttype, xdr::ToXdr,
    Address, Bytes, BytesN, Env, String, Vec,
};

pub const DOMAIN: &[u8; 17] = b"LIFEBOAT-RADAR-v1";
pub const ML_DSA_CONTEXT: &[u8; 13] = b"nido-mldsa-v1";

pub const DAY: u64 = 86_400;
const USD: i128 = 10_000_000;
/// Full weight, in basis points.
pub const FULL: u32 = 10_000;
pub const MIN_AGE: u64 = 7 * DAY;
pub const FULL_AGE: u64 = 90 * DAY;
pub const FULL_BALANCE_USD: i128 = 500 * USD;
pub const DECAY: u64 = 180 * DAY;
pub const MAX_PER_DAY: u32 = 3;
pub const MAX_REPORTS: u32 = 32;
/// A target is flagged when its decayed score reaches one full report.
pub const FLAG_AT: u32 = FULL;
pub const ESTABLISHED: u32 = FULL / 4;
const MAX_APPEAL: u32 = 280;
const TTL: u32 = 180 * 17_280;

#[contracterror]
#[derive(Copy, Clone, Debug, Eq, PartialEq, PartialOrd, Ord)]
#[repr(u32)]
pub enum Error {
    NotALifeboat = 1,
    NoSuchTransfer = 2,
    NotVetoed = 3,
    UnknownGuardian = 4,
    SignatureExpired = 5,
    AlreadyReported = 6,
    RateLimited = 7,
    AppealTooLong = 8,
}

#[contracttype]
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct RadarConfig {
    pub factory: Address,
    pub price_guard: Address,
    /// Assets counted towards an account's balance (e.g. XLM, USDC SACs).
    pub assets: Vec<Address>,
}

#[contracttype]
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Report {
    pub account: Address,
    pub transfer_id: u64,
    /// Weight at report time, basis points (0..=10_000).
    pub weight: u32,
    pub at: u64,
}

#[contracttype]
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct RadarScore {
    /// Sum of decayed weights, basis points (10_000 = one full report).
    pub score: u32,
    pub flagged: bool,
    pub reporters: u32,
    /// Reporters whose decayed weight is at least a quarter of full.
    pub established: u32,
    pub last_report_at: u64,
    pub appeal: Option<String>,
}

#[contracttype]
#[derive(Clone)]
enum Key {
    Config,
    Reports(Address),
    Used(Address, u64),
    Daily(Address),
    Appeal(Address),
}

#[contractevent]
pub struct Reported {
    #[topic]
    pub target: Address,
    pub account: Address,
    pub transfer_id: u64,
    pub weight: u32,
}

#[contractevent]
pub struct Appealed {
    #[topic]
    pub target: Address,
    pub statement: String,
}

#[contractclient(name = "AccountClient")]
pub trait LifeboatAccount {
    fn config(e: Env) -> Config;
    fn get_transfer(e: Env, id: u64) -> Option<PendingTransfer>;
}

#[contractclient(name = "FactoryClient")]
pub trait Factory {
    fn deployed_at(e: Env, account: Address) -> Option<u64>;
}

#[contractclient(name = "GuardClient")]
pub trait Guard {
    fn usd_value(e: Env, asset: Address, amount: i128) -> Option<i128>;
}

#[contractclient(name = "TokenClient")]
pub trait Token {
    fn balance(e: Env, id: Address) -> i128;
}

/// Weight of a report from an account `age` seconds old holding
/// `balance_usd` (7 decimals). Pure; basis points.
pub fn weight(age: u64, balance_usd: i128) -> u32 {
    if age < MIN_AGE || balance_usd <= 0 {
        return 0;
    }
    let a = age.min(FULL_AGE) as u128 * FULL as u128 / FULL_AGE as u128;
    let b = balance_usd.min(FULL_BALANCE_USD) as u128 * FULL as u128 / FULL_BALANCE_USD as u128;
    (a * b / FULL as u128) as u32
}

/// `w` after `elapsed` seconds of linear decay to zero over 180 days.
pub fn decayed(w: u32, elapsed: u64) -> u32 {
    if elapsed >= DECAY {
        return 0;
    }
    (w as u128 * (DECAY - elapsed) as u128 / DECAY as u128) as u32
}

/// The 32-byte digest a guardian signs to report the recipient of `transfer_id`.
pub fn report_digest(
    e: &Env,
    account: &Address,
    transfer_id: u64,
    expiry_ledger: u32,
) -> BytesN<32> {
    let mut m = Bytes::from_array(e, DOMAIN);
    m.extend_from_array(&e.ledger().network_id().to_array());
    m.append(&e.current_contract_address().to_xdr(e));
    m.append(&account.clone().to_xdr(e));
    m.extend_from_array(&transfer_id.to_be_bytes());
    m.extend_from_array(&expiry_ledger.to_be_bytes());
    e.crypto().sha256(&m).into()
}

fn balance_usd(e: &Env, c: &RadarConfig, account: &Address) -> i128 {
    let guard = GuardClient::new(e, &c.price_guard);
    let mut total: i128 = 0;
    for asset in c.assets.iter() {
        let bal = match TokenClient::new(e, &asset).try_balance(account) {
            Ok(Ok(b)) => b,
            _ => 0,
        };
        if bal <= 0 {
            continue;
        }
        // A refused price counts as zero here: unpriced balances earn no weight.
        if let Ok(Ok(Some(v))) = guard.try_usd_value(&asset, &bal) {
            total = total.saturating_add(v);
        }
    }
    total
}

#[contract]
pub struct ScamRadar;

#[contractimpl]
impl ScamRadar {
    /// Configuration is fixed at deploy: no admin, no way to delete reports.
    pub fn __constructor(e: Env, config: RadarConfig) {
        e.storage().instance().set(&Key::Config, &config);
        e.storage().instance().extend_ttl(TTL / 2, TTL);
    }

    /// Report the recipient of a vetoed transfer as a scam. Needs an ML-DSA-65
    /// signature from one of that account's guardians over `report_digest`.
    /// Returns the report's weight. Anyone may submit it (e.g. a relayer).
    pub fn report(
        e: Env,
        account: Address,
        transfer_id: u64,
        sig: GuardianSig,
    ) -> Result<u32, Error> {
        e.storage().instance().extend_ttl(TTL / 2, TTL);
        let c: RadarConfig = e.storage().instance().get(&Key::Config).unwrap();
        let born = FactoryClient::new(&e, &c.factory)
            .deployed_at(&account)
            .ok_or(Error::NotALifeboat)?;
        let acct = AccountClient::new(&e, &account);
        let t = acct
            .get_transfer(&transfer_id)
            .ok_or(Error::NoSuchTransfer)?;
        if t.status != TransferStatus::Vetoed {
            return Err(Error::NotVetoed);
        }
        if e.ledger().sequence() > sig.expiry_ledger {
            return Err(Error::SignatureExpired);
        }
        let pk: Bytes = sig.public_key.clone().into();
        let who: BytesN<32> = e.crypto().sha256(&pk).into();
        if !acct.config().guardians.contains(&who) {
            return Err(Error::UnknownGuardian);
        }
        let used = Key::Used(account.clone(), transfer_id);
        if e.storage().persistent().has(&used) {
            return Err(Error::AlreadyReported);
        }
        let now = e.ledger().timestamp();
        let day = now / DAY;
        let dkey = Key::Daily(account.clone());
        let (d, n): (u64, u32) = e.storage().temporary().get(&dkey).unwrap_or((day, 0));
        let n = if d == day { n } else { 0 };
        if n >= MAX_PER_DAY {
            return Err(Error::RateLimited);
        }
        // Traps on a bad signature (CAP-87): the whole call fails.
        e.crypto().ml_dsa_65_verify(
            &sig.public_key,
            &report_digest(&e, &account, transfer_id, sig.expiry_ledger).into(),
            &sig.signature,
            &Bytes::from_array(&e, ML_DSA_CONTEXT),
        );

        let w = weight(now.saturating_sub(born), balance_usd(&e, &c, &account));
        let rkey = Key::Reports(t.to.clone());
        let mut list: Vec<Report> = e.storage().persistent().get(&rkey).unwrap_or(Vec::new(&e));
        // One counted report per account per target: keep the newest.
        if let Some(i) = list.iter().position(|r| r.account == account) {
            list.remove(i as u32);
        }
        if list.len() >= MAX_REPORTS {
            list.remove(0);
        }
        list.push_back(Report {
            account: account.clone(),
            transfer_id,
            weight: w,
            at: now,
        });
        e.storage().persistent().set(&rkey, &list);
        e.storage().persistent().extend_ttl(&rkey, TTL / 2, TTL);
        e.storage().persistent().set(&used, &true);
        e.storage().persistent().extend_ttl(&used, TTL / 2, TTL);
        e.storage().temporary().set(&dkey, &(day, n + 1));
        e.storage()
            .temporary()
            .extend_ttl(&dkey, 2 * 17_280, 2 * 17_280);
        Reported {
            target: t.to,
            account,
            transfer_id,
            weight: w,
        }
        .publish(&e);
        Ok(w)
    }

    /// The flagged address explains itself; shown next to the warning.
    pub fn appeal(e: Env, target: Address, statement: String) -> Result<(), Error> {
        target.require_auth();
        if statement.len() > MAX_APPEAL {
            return Err(Error::AppealTooLong);
        }
        let k = Key::Appeal(target.clone());
        e.storage().persistent().set(&k, &statement);
        e.storage().persistent().extend_ttl(&k, TTL / 2, TTL);
        Appealed { target, statement }.publish(&e);
        Ok(())
    }

    pub fn score(e: Env, target: Address) -> RadarScore {
        let now = e.ledger().timestamp();
        let list: Vec<Report> = e
            .storage()
            .persistent()
            .get(&Key::Reports(target.clone()))
            .unwrap_or(Vec::new(&e));
        let (mut score, mut reporters, mut established, mut last) = (0u32, 0u32, 0u32, 0u64);
        for r in list.iter() {
            let d = decayed(r.weight, now.saturating_sub(r.at));
            score = score.saturating_add(d);
            if now.saturating_sub(r.at) < DECAY {
                reporters += 1;
            }
            if d >= ESTABLISHED {
                established += 1;
            }
            last = last.max(r.at);
        }
        RadarScore {
            score,
            flagged: score >= FLAG_AT,
            reporters,
            established,
            last_report_at: last,
            appeal: e.storage().persistent().get(&Key::Appeal(target)),
        }
    }

    pub fn reports(e: Env, target: Address) -> Vec<Report> {
        e.storage()
            .persistent()
            .get(&Key::Reports(target))
            .unwrap_or(Vec::new(&e))
    }

    pub fn config(e: Env) -> RadarConfig {
        e.storage().instance().get(&Key::Config).unwrap()
    }
}

#[cfg(test)]
mod test;
