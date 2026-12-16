//! Storage layout and TTL handling.
//!
//! - Instance storage: configuration, freeze state, counters, last activity.
//! - Persistent storage: queued transfers, proposals, schedules, buckets,
//!   contacts, allowlist entries, nonces, the inheritance claim.
//!
//! Every write extends the TTL of what it touched, and every entry point
//! extends the instance, so an account in use never archives. If an entry
//! does archive anyway, it can be restored with `stellar contract restore`
//! (see docs/ARCHITECTURE.md); nothing here treats "missing" as "allowed".

use soroban_sdk::{contracttype, Address, BytesN, Env, Symbol, Vec};

use crate::policy::{Ring, BUCKETS};
use crate::types::{Config, InheritanceClaim, PendingTransfer, Proposal, Schedule};

/// ~5 s ledgers: 17,280 ledgers per day.
pub const DAY_LEDGERS: u32 = 17_280;
/// Extend to ~120 days whenever fewer than ~90 days remain.
pub const BUMP_TO: u32 = 120 * DAY_LEDGERS;
pub const BUMP_WHEN_BELOW: u32 = 90 * DAY_LEDGERS;

/// At most this many queued transfers / proposals / schedules can be open,
/// so views and loops stay bounded.
pub const MAX_OPEN: u32 = 20;

#[contracttype]
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Bucket {
    Instant,
    Contact,
}

#[contracttype]
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct RingData {
    pub hour: Vec<u64>,
    pub usd: Vec<i128>,
}

#[contracttype]
#[derive(Clone, Debug, PartialEq, Eq)]
pub enum Key {
    // instance
    Config,
    Frozen,
    FreezeChangedAt,
    LastActivity,
    NextTransferId,
    NextProposalId,
    NextScheduleId,
    OpenTransfers,
    OpenProposals,
    OpenSchedules,
    // persistent
    Transfer(u64),
    Proposal(u64),
    Schedule(u64),
    Ring(Bucket),
    /// Active contact (value: the time it became active).
    Contact(Address),
    Allowed(Address, Symbol),
    /// Last nonce per guardian key hash, or per freeze key.
    Nonce(BytesN<32>),
    Inheritance,
    /// Full muxed destination (strkey) of a queued transfer, when it has an
    /// id: e.g. an anchor's `M…` address for a cash-out.
    MuxedTo(u64),
}

pub fn bump_instance(e: &Env) {
    e.storage().instance().extend_ttl(BUMP_WHEN_BELOW, BUMP_TO);
}

fn bump(e: &Env, k: &Key) {
    e.storage()
        .persistent()
        .extend_ttl(k, BUMP_WHEN_BELOW, BUMP_TO);
}

fn put<V: soroban_sdk::IntoVal<Env, soroban_sdk::Val>>(e: &Env, k: &Key, v: &V) {
    e.storage().persistent().set(k, v);
    bump(e, k);
}

fn get<V: soroban_sdk::TryFromVal<Env, soroban_sdk::Val>>(e: &Env, k: &Key) -> Option<V> {
    let v = e.storage().persistent().get(k);
    if v.is_some() {
        bump(e, k);
    }
    v
}

// ---- instance -------------------------------------------------------------

pub fn config(e: &Env) -> Config {
    e.storage()
        .instance()
        .get(&Key::Config)
        .expect("initialized")
}

pub fn set_config(e: &Env, c: &Config) {
    e.storage().instance().set(&Key::Config, c);
}

pub fn is_frozen(e: &Env) -> bool {
    e.storage().instance().get(&Key::Frozen).unwrap_or(false)
}

pub fn freeze_changed_at(e: &Env) -> Option<u64> {
    e.storage().instance().get(&Key::FreezeChangedAt)
}

pub fn set_frozen(e: &Env, frozen: bool) {
    e.storage().instance().set(&Key::Frozen, &frozen);
    e.storage()
        .instance()
        .set(&Key::FreezeChangedAt, &e.ledger().timestamp());
}

pub fn last_activity(e: &Env) -> u64 {
    e.storage().instance().get(&Key::LastActivity).unwrap_or(0)
}

pub fn touch_activity(e: &Env) {
    e.storage()
        .instance()
        .set(&Key::LastActivity, &e.ledger().timestamp());
}

fn next_id(e: &Env, k: &Key) -> u64 {
    let id: u64 = e.storage().instance().get(k).unwrap_or(1);
    e.storage().instance().set(k, &(id + 1));
    id
}

fn open(e: &Env, k: &Key) -> Vec<u64> {
    e.storage().instance().get(k).unwrap_or(Vec::new(e))
}

fn set_open(e: &Env, k: &Key, v: &Vec<u64>) {
    e.storage().instance().set(k, v);
}

/// Adds `id` to an open list; `false` if the list is full.
fn push_open(e: &Env, k: &Key, id: u64) -> bool {
    let mut v = open(e, k);
    if v.len() >= MAX_OPEN {
        return false;
    }
    v.push_back(id);
    set_open(e, k, &v);
    true
}

fn remove_open(e: &Env, k: &Key, id: u64) {
    let v = open(e, k);
    let mut out = Vec::new(e);
    for x in v.iter() {
        if x != id {
            out.push_back(x);
        }
    }
    set_open(e, k, &out);
}

// ---- transfers ------------------------------------------------------------

pub fn new_transfer_id(e: &Env) -> u64 {
    next_id(e, &Key::NextTransferId)
}

pub fn open_transfers(e: &Env) -> Vec<u64> {
    open(e, &Key::OpenTransfers)
}

pub fn open_transfer(e: &Env, id: u64) -> bool {
    push_open(e, &Key::OpenTransfers, id)
}

pub fn close_transfer(e: &Env, id: u64) {
    remove_open(e, &Key::OpenTransfers, id)
}

pub fn transfer(e: &Env, id: u64) -> Option<PendingTransfer> {
    get(e, &Key::Transfer(id))
}

pub fn set_transfer(e: &Env, t: &PendingTransfer) {
    put(e, &Key::Transfer(t.id), t)
}

pub fn muxed_to(e: &Env, id: u64) -> Option<soroban_sdk::String> {
    get(e, &Key::MuxedTo(id))
}

pub fn set_muxed_to(e: &Env, id: u64, strkey: &soroban_sdk::String) {
    put(e, &Key::MuxedTo(id), strkey)
}

// ---- proposals ------------------------------------------------------------

pub fn new_proposal_id(e: &Env) -> u64 {
    next_id(e, &Key::NextProposalId)
}

pub fn open_proposals(e: &Env) -> Vec<u64> {
    open(e, &Key::OpenProposals)
}

pub fn open_proposal(e: &Env, id: u64) -> bool {
    push_open(e, &Key::OpenProposals, id)
}

pub fn close_proposal(e: &Env, id: u64) {
    remove_open(e, &Key::OpenProposals, id)
}

pub fn proposal(e: &Env, id: u64) -> Option<Proposal> {
    get(e, &Key::Proposal(id))
}

pub fn set_proposal(e: &Env, p: &Proposal) {
    put(e, &Key::Proposal(p.id), p)
}

// ---- schedules ------------------------------------------------------------

pub fn new_schedule_id(e: &Env) -> u64 {
    next_id(e, &Key::NextScheduleId)
}

pub fn open_schedules(e: &Env) -> Vec<u64> {
    open(e, &Key::OpenSchedules)
}

pub fn open_schedule(e: &Env, id: u64) -> bool {
    push_open(e, &Key::OpenSchedules, id)
}

pub fn close_schedule(e: &Env, id: u64) {
    remove_open(e, &Key::OpenSchedules, id);
    e.storage().persistent().remove(&Key::Schedule(id));
}

pub fn schedule(e: &Env, id: u64) -> Option<Schedule> {
    get(e, &Key::Schedule(id))
}

pub fn set_schedule(e: &Env, s: &Schedule) {
    put(e, &Key::Schedule(s.id), s)
}

// ---- rolling caps -----------------------------------------------------------

pub fn ring(e: &Env, b: Bucket) -> Ring {
    let mut r = Ring::new();
    if let Some(d) = get::<RingData>(e, &Key::Ring(b)) {
        if d.hour.len() == BUCKETS as u32 && d.usd.len() == BUCKETS as u32 {
            for i in 0..BUCKETS {
                r.hour[i] = d.hour.get_unchecked(i as u32);
                r.usd[i] = d.usd.get_unchecked(i as u32);
            }
        } else {
            // Corrupt state must never mean "nothing spent".
            r.usd[0] = -1;
        }
    }
    r
}

pub fn set_ring(e: &Env, b: Bucket, r: &Ring) {
    let mut hour = Vec::new(e);
    let mut usd = Vec::new(e);
    for i in 0..BUCKETS {
        hour.push_back(r.hour[i]);
        usd.push_back(r.usd[i]);
    }
    put(e, &Key::Ring(b), &RingData { hour, usd })
}

// ---- contacts, allowlist, nonces -------------------------------------------

pub fn contact_active(e: &Env, a: &Address) -> bool {
    get::<u64>(e, &Key::Contact(a.clone())).is_some()
}

pub fn add_contact(e: &Env, a: &Address) {
    put(e, &Key::Contact(a.clone()), &e.ledger().timestamp())
}

pub fn remove_contact(e: &Env, a: &Address) {
    e.storage().persistent().remove(&Key::Contact(a.clone()))
}

pub fn allowed(e: &Env, c: &Address, f: &Symbol) -> bool {
    get::<bool>(e, &Key::Allowed(c.clone(), f.clone())).unwrap_or(false)
}

pub fn set_allowed(e: &Env, c: &Address, f: &Symbol, on: bool) {
    let k = Key::Allowed(c.clone(), f.clone());
    if on {
        put(e, &k, &true)
    } else {
        e.storage().persistent().remove(&k)
    }
}

pub fn nonce(e: &Env, who: &BytesN<32>) -> u64 {
    get(e, &Key::Nonce(who.clone())).unwrap_or(0)
}

pub fn set_nonce(e: &Env, who: &BytesN<32>, n: u64) {
    put(e, &Key::Nonce(who.clone()), &n)
}

// ---- inheritance ------------------------------------------------------------

pub fn claim(e: &Env) -> Option<InheritanceClaim> {
    get(e, &Key::Inheritance)
}

pub fn set_claim(e: &Env, c: Option<&InheritanceClaim>) {
    match c {
        Some(c) => put(e, &Key::Inheritance, c),
        None => e.storage().persistent().remove(&Key::Inheritance),
    }
}
