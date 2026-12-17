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
//!
//! ## Anonymous reports (Semaphore v4)
//!
//! A named report says which family was targeted. A guardian who would
//! rather not say that can report anonymously instead:
//! 1. Once, a guardian of an account that is at least 7 days old and holds
//!    at least $50 `join`s the radar's group with a Semaphore identity
//!    commitment (ML-DSA-signed, one commitment per account). The group is a
//!    Lean incremental Merkle tree (Poseidon) kept **on-chain**, so no admin
//!    or server decides who is in it.
//! 2. Later, `report_anon` takes a Groth16 proof (BN254 host functions,
//!    official Semaphore verification keys) that "some member of the group
//!    reports this address". The contract binds the proof to the target
//!    address itself, and the nullifier lets each member report a given
//!    address once, ever. Each anonymous report has the fixed weight
//!    `ANON_WEIGHT` (a quarter of a full report), so the weight cannot hint
//!    at which account filed it.
//!
//! Honest limits: joining is public (only the report is anonymous);
//! eligibility is checked when joining, not when reporting; BN254 is not
//! post-quantum, so this only protects an advisory signal and no path that
//! moves money or changes rules ever relies on it.
#![no_std]

use lifeboat_common::types::{Config, GuardianSig, PendingTransfer, TransferStatus};
use soroban_poseidon::poseidon_hash;
use soroban_sdk::{
    contract, contractclient, contracterror, contractevent, contractimpl, contracttype,
    crypto::bn254::{Bn254Fr, Bn254G1Affine, Bn254G2Affine},
    vec,
    xdr::ToXdr,
    Address, Bytes, BytesN, Env, String, Vec, U256,
};

mod semaphore_vk;
#[cfg(test)]
mod zk_fixture;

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
/// Weight of one anonymous report: fixed, so it can't hint at the reporter.
pub const ANON_WEIGHT: u32 = FULL / 4;
/// Joining the anonymous group needs an account at least `MIN_AGE` old with this much.
pub const JOIN_BALANCE_USD: i128 = 50 * USD;
/// Largest group tree depth with an embedded verification key (1024 members).
pub const ZK_MAX_DEPTH: u32 = semaphore_vk::MAX_DEPTH;
pub const JOIN_DOMAIN: &[u8; 22] = b"LIFEBOAT-RADAR-JOIN-v1";
pub const ZK_MSG_DOMAIN: &[u8; 24] = b"LIFEBOAT-RADAR-ZK-MSG-v1";
pub const ZK_SCOPE_DOMAIN: &[u8; 26] = b"LIFEBOAT-RADAR-ZK-SCOPE-v1";
/// The BN254 scalar field modulus r, big-endian. Public inputs must be < r,
/// otherwise x and x + r would be two encodings of one nullifier.
const R_BE: [u8; 32] = [
    0x30, 0x64, 0x4e, 0x72, 0xe1, 0x31, 0xa0, 0x29, 0xb8, 0x50, 0x45, 0xb6, 0x81, 0x81, 0x58, 0x5d,
    0x28, 0x33, 0xe8, 0x48, 0x79, 0xb9, 0x70, 0x91, 0x43, 0xe1, 0xf5, 0x93, 0xf0, 0x00, 0x00, 0x01,
];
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
    /// Joining needs an account at least 7 days old holding at least $50.
    NotEligible = 9,
    AlreadyJoined = 10,
    CommitmentTaken = 11,
    GroupFull = 12,
    UnknownRoot = 13,
    BadDepth = 14,
    NonCanonical = 15,
    NullifierUsed = 16,
    InvalidProof = 17,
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
    /// How many of `reporters` reported anonymously.
    pub anonymous: u32,
}

#[contracttype]
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct AnonReport {
    pub nullifier: BytesN<32>,
    pub weight: u32,
    pub at: u64,
}

/// The anonymous group: a Lean incremental Merkle tree (zk-kit LeanIMT).
#[contracttype]
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Group {
    pub size: u32,
    pub depth: u32,
    pub root: BytesN<32>,
}

#[contracttype]
#[derive(Clone)]
struct Tree {
    size: u32,
    depth: u32,
    /// sideNodes[0..=depth]; sideNodes[depth] is the root.
    side: Vec<U256>,
}

#[contracttype]
#[derive(Clone)]
enum Key {
    Config,
    Reports(Address),
    Used(Address, u64),
    Daily(Address),
    Appeal(Address),
    Tree,
    Member(u32),
    Joined(Address),
    Commitment(BytesN<32>),
    /// A root the group has had, mapped to the group size at that root.
    Root(BytesN<32>),
    Nullifier(BytesN<32>),
    AnonReports(Address),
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

#[contractevent]
pub struct Joined {
    pub index: u32,
    pub commitment: BytesN<32>,
    pub root: BytesN<32>,
}

#[contractevent]
pub struct AnonReported {
    #[topic]
    pub target: Address,
    pub nullifier: BytesN<32>,
    pub weight: u32,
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

/// The 32-byte digest a guardian signs to put `commitment` in the anonymous group.
pub fn join_digest(
    e: &Env,
    account: &Address,
    commitment: &BytesN<32>,
    expiry_ledger: u32,
) -> BytesN<32> {
    let mut m = Bytes::from_array(e, JOIN_DOMAIN);
    m.extend_from_array(&e.ledger().network_id().to_array());
    m.append(&e.current_contract_address().to_xdr(e));
    m.append(&account.clone().to_xdr(e));
    m.extend_from_array(&commitment.to_array());
    m.extend_from_array(&expiry_ledger.to_be_bytes());
    e.crypto().sha256(&m).into()
}

/// sha256(domain || address XDR) with the top byte cleared, so it fits the field.
fn tagged(e: &Env, domain: &[u8], target: &Address) -> [u8; 32] {
    let mut m = Bytes::from_slice(e, domain);
    m.append(&target.clone().to_xdr(e));
    let mut h = e.crypto().sha256(&m).to_array();
    h[0] = 0;
    h
}

/// Semaphore's `hash(x)`: keccak256 of the 32-byte value, shifted right 8 bits.
fn semaphore_hash(e: &Env, x: &[u8; 32]) -> BytesN<32> {
    let k = e.crypto().keccak256(&Bytes::from_array(e, x)).to_array();
    let mut out = [0u8; 32];
    out[1..].copy_from_slice(&k[..31]);
    BytesN::from_array(e, &out)
}

/// The proof's message and scope public inputs for a report about `target`.
/// Both depend on the target only, so a proof is bound to one address and
/// each member gets one nullifier per address.
pub fn anon_signals(e: &Env, target: &Address) -> (BytesN<32>, BytesN<32>) {
    (
        semaphore_hash(e, &tagged(e, ZK_MSG_DOMAIN, target)),
        semaphore_hash(e, &tagged(e, ZK_SCOPE_DOMAIN, target)),
    )
}

fn canonical(v: &BytesN<32>) -> bool {
    v.to_array() < R_BE
}

fn g1(e: &Env, b: &[u8; 64]) -> Bn254G1Affine {
    Bn254G1Affine::from_bytes(BytesN::from_array(e, b))
}

fn g2(e: &Env, b: &[u8; 128]) -> Bn254G2Affine {
    Bn254G2Affine::from_bytes(BytesN::from_array(e, b))
}

/// Groth16 check of a Semaphore v4 proof for tree `depth` with public
/// signals [root, nullifier, hash(message), hash(scope)], against the
/// official verification key for that depth. Inputs must be canonical.
#[allow(clippy::too_many_arguments)]
fn groth16(
    e: &Env,
    depth: u32,
    signals: [&BytesN<32>; 4],
    a: &BytesN<64>,
    b: &BytesN<128>,
    c: &BytesN<64>,
) -> bool {
    let i = (depth - 1) as usize;
    let ic = &semaphore_vk::IC[i];
    let bn = e.crypto().bn254();
    let mut vk_x = g1(e, &ic[0]);
    for (k, s) in signals.iter().enumerate() {
        let term = bn.g1_mul(&g1(e, &ic[k + 1]), &Bn254Fr::from_bytes((*s).clone()));
        vk_x = bn.g1_add(&vk_x, &term);
    }
    let neg_a = -Bn254G1Affine::from_bytes(a.clone());
    bn.pairing_check(
        vec![
            e,
            neg_a,
            g1(e, &semaphore_vk::ALPHA),
            vk_x,
            Bn254G1Affine::from_bytes(c.clone()),
        ],
        vec![
            e,
            Bn254G2Affine::from_bytes(b.clone()),
            g2(e, &semaphore_vk::BETA),
            g2(e, &semaphore_vk::GAMMA),
            g2(e, &semaphore_vk::DELTA[i]),
        ],
    )
}

fn u256(e: &Env, b: &BytesN<32>) -> U256 {
    U256::from_be_bytes(e, &b.clone().into())
}

fn bytes32(e: &Env, x: &U256) -> BytesN<32> {
    let b = x.to_be_bytes();
    let mut out = [0u8; 32];
    b.copy_into_slice(&mut out);
    BytesN::from_array(e, &out)
}

/// zk-kit LeanIMT insert: returns the new root.
fn insert(e: &Env, t: &mut Tree, leaf: U256) -> U256 {
    let index = t.size;
    if (1u64 << t.depth) < index as u64 + 1 {
        t.depth += 1;
    }
    let mut node = leaf;
    for level in 0..t.depth {
        if (index >> level) & 1 == 1 {
            let left = t.side.get(level).unwrap();
            node = poseidon_hash::<3, Bn254Fr>(e, &vec![e, left, node]);
        } else if level < t.side.len() {
            t.side.set(level, node.clone());
        } else {
            t.side.push_back(node.clone());
        }
    }
    if t.depth < t.side.len() {
        t.side.set(t.depth, node.clone());
    } else {
        t.side.push_back(node.clone());
    }
    t.size += 1;
    node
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
        let anon: Vec<AnonReport> = e
            .storage()
            .persistent()
            .get(&Key::AnonReports(target.clone()))
            .unwrap_or(Vec::new(&e));
        let mut anonymous = 0u32;
        for r in anon.iter() {
            score = score.saturating_add(decayed(r.weight, now.saturating_sub(r.at)));
            if now.saturating_sub(r.at) < DECAY {
                reporters += 1;
                anonymous += 1;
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
            anonymous,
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

    /// Put a Semaphore identity commitment in the anonymous reporters' group.
    /// Needs an ML-DSA-65 signature from a guardian of `account` over
    /// `join_digest`; the account must be at least 7 days old and hold at
    /// least $50. One commitment per account. Returns the member's index.
    pub fn join(
        e: Env,
        account: Address,
        commitment: BytesN<32>,
        sig: GuardianSig,
    ) -> Result<u32, Error> {
        e.storage().instance().extend_ttl(TTL / 2, TTL);
        let c: RadarConfig = e.storage().instance().get(&Key::Config).unwrap();
        let born = FactoryClient::new(&e, &c.factory)
            .deployed_at(&account)
            .ok_or(Error::NotALifeboat)?;
        if e.ledger().sequence() > sig.expiry_ledger {
            return Err(Error::SignatureExpired);
        }
        let pk: Bytes = sig.public_key.clone().into();
        let who: BytesN<32> = e.crypto().sha256(&pk).into();
        if !AccountClient::new(&e, &account)
            .config()
            .guardians
            .contains(&who)
        {
            return Err(Error::UnknownGuardian);
        }
        let joined = Key::Joined(account.clone());
        if e.storage().persistent().has(&joined) {
            return Err(Error::AlreadyJoined);
        }
        if !canonical(&commitment) || commitment.to_array() == [0u8; 32] {
            return Err(Error::NonCanonical);
        }
        let ckey = Key::Commitment(commitment.clone());
        if e.storage().persistent().has(&ckey) {
            return Err(Error::CommitmentTaken);
        }
        let now = e.ledger().timestamp();
        if now.saturating_sub(born) < MIN_AGE || balance_usd(&e, &c, &account) < JOIN_BALANCE_USD {
            return Err(Error::NotEligible);
        }
        let mut t: Tree = e.storage().persistent().get(&Key::Tree).unwrap_or(Tree {
            size: 0,
            depth: 0,
            side: Vec::new(&e),
        });
        if t.size >= 1u32 << ZK_MAX_DEPTH {
            return Err(Error::GroupFull);
        }
        // Traps on a bad signature (CAP-87): the whole call fails.
        e.crypto().ml_dsa_65_verify(
            &sig.public_key,
            &join_digest(&e, &account, &commitment, sig.expiry_ledger).into(),
            &sig.signature,
            &Bytes::from_array(&e, ML_DSA_CONTEXT),
        );

        let index = t.size;
        let root = bytes32(&e, &insert(&e, &mut t, u256(&e, &commitment)));
        let p = e.storage().persistent();
        p.set(&Key::Tree, &t);
        p.set(&Key::Member(index), &commitment);
        p.set(&joined, &index);
        p.set(&ckey, &index);
        p.set(&Key::Root(root.clone()), &t.size);
        for k in [
            Key::Tree,
            Key::Member(index),
            joined,
            ckey,
            Key::Root(root.clone()),
        ] {
            p.extend_ttl(&k, TTL / 2, TTL);
        }
        Joined {
            index,
            commitment,
            root,
        }
        .publish(&e);
        Ok(index)
    }

    /// Report `target` anonymously with a Semaphore v4 proof of membership.
    /// `root` may be any root the group has had (members are never removed,
    /// so an older root is still a true statement; it only has a smaller
    /// crowd to hide in). `depth` picks the verification key (1..=10).
    /// Anyone may submit it. Returns the report's weight.
    #[allow(clippy::too_many_arguments)]
    pub fn report_anon(
        e: Env,
        target: Address,
        depth: u32,
        root: BytesN<32>,
        nullifier: BytesN<32>,
        a: BytesN<64>,
        b: BytesN<128>,
        c: BytesN<64>,
    ) -> Result<u32, Error> {
        e.storage().instance().extend_ttl(TTL / 2, TTL);
        if !e.storage().persistent().has(&Key::Root(root.clone())) {
            return Err(Error::UnknownRoot);
        }
        let nkey = Key::Nullifier(nullifier.clone());
        if e.storage().persistent().has(&nkey) {
            return Err(Error::NullifierUsed);
        }
        if !Self::verify_anon(
            e.clone(),
            target.clone(),
            depth,
            root,
            nullifier.clone(),
            a,
            b,
            c,
        )? {
            return Err(Error::InvalidProof);
        }
        let now = e.ledger().timestamp();
        let rkey = Key::AnonReports(target.clone());
        let mut list: Vec<AnonReport> = e.storage().persistent().get(&rkey).unwrap_or(Vec::new(&e));
        if list.len() >= MAX_REPORTS {
            list.remove(0);
        }
        list.push_back(AnonReport {
            nullifier: nullifier.clone(),
            weight: ANON_WEIGHT,
            at: now,
        });
        let p = e.storage().persistent();
        p.set(&rkey, &list);
        p.extend_ttl(&rkey, TTL / 2, TTL);
        p.set(&nkey, &true);
        p.extend_ttl(&nkey, TTL / 2, TTL);
        AnonReported {
            target,
            nullifier,
            weight: ANON_WEIGHT,
        }
        .publish(&e);
        Ok(ANON_WEIGHT)
    }

    /// Stateless: does this proof say "a member of the group with `root`
    /// reports `target`"? Does not check that the root is the group's or
    /// that the nullifier is unused (`report_anon` does both).
    #[allow(clippy::too_many_arguments)]
    pub fn verify_anon(
        e: Env,
        target: Address,
        depth: u32,
        root: BytesN<32>,
        nullifier: BytesN<32>,
        a: BytesN<64>,
        b: BytesN<128>,
        c: BytesN<64>,
    ) -> Result<bool, Error> {
        if depth == 0 || depth > ZK_MAX_DEPTH {
            return Err(Error::BadDepth);
        }
        if !canonical(&root) || !canonical(&nullifier) {
            return Err(Error::NonCanonical);
        }
        let (msg, scope) = anon_signals(&e, &target);
        Ok(groth16(
            &e,
            depth,
            [&root, &nullifier, &msg, &scope],
            &a,
            &b,
            &c,
        ))
    }

    pub fn group(e: Env) -> Group {
        let t: Option<Tree> = e.storage().persistent().get(&Key::Tree);
        match t {
            Some(t) => Group {
                size: t.size,
                depth: t.depth,
                root: bytes32(&e, &t.side.get(t.depth).unwrap()),
            },
            None => Group {
                size: 0,
                depth: 0,
                root: BytesN::from_array(&e, &[0u8; 32]),
            },
        }
    }

    /// Members' commitments in join order, `start..start+limit` (limit <= 200).
    /// Clients rebuild the tree from these to make a proof.
    pub fn members(e: Env, start: u32, limit: u32) -> Vec<BytesN<32>> {
        let mut out = Vec::new(&e);
        let end = start.saturating_add(limit.min(200));
        for i in start..end {
            match e.storage().persistent().get(&Key::Member(i)) {
                Some(m) => out.push_back(m),
                None => break,
            }
        }
        out
    }

    /// Group size at `root`, if the group has ever had that root.
    pub fn root_size(e: Env, root: BytesN<32>) -> Option<u32> {
        e.storage().persistent().get(&Key::Root(root))
    }

    pub fn anon_reports(e: Env, target: Address) -> Vec<AnonReport> {
        e.storage()
            .persistent()
            .get(&Key::AnonReports(target))
            .unwrap_or(Vec::new(&e))
    }
}

#[cfg(test)]
mod test;
