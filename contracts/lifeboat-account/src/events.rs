//! Events. Topic names are stable: the indexer and alert services depend on
//! them. The first topic is the snake_case struct name (e.g. `queued`).

use soroban_sdk::{contractevent, Address, BytesN, Vec};

use crate::types::{AdminChange, Limits};

#[contractevent]
pub struct Queued {
    #[topic]
    pub id: u64,
    pub asset: Address,
    pub to: Address,
    pub amount: i128,
    pub usd: Option<i128>,
    pub executable_after: u64,
}

#[contractevent]
pub struct Executed {
    #[topic]
    pub id: u64,
    pub asset: Address,
    pub to: Address,
    pub amount: i128,
    pub early: bool,
}

#[contractevent]
pub struct Cancelled {
    #[topic]
    pub id: u64,
}

#[contractevent]
pub struct Vetoed {
    #[topic]
    pub id: u64,
    pub guardian: BytesN<32>,
}

#[contractevent]
pub struct EarlyApproved {
    #[topic]
    pub id: u64,
    pub guardians: Vec<BytesN<32>>,
}

/// `by`: 0 = owner, 1 = guardian, 2 = freeze-only key.
#[contractevent]
pub struct Frozen {
    pub by: u32,
}

#[contractevent]
pub struct Unfrozen {
    pub with_guardian: bool,
}

#[contractevent]
pub struct Rescued {
    #[topic]
    pub asset: Address,
    pub amount: i128,
    pub vault: Address,
}

#[contractevent]
pub struct AdminProposed {
    #[topic]
    pub id: u64,
    pub change: AdminChange,
    pub by_guardian: bool,
    pub apply_after: u64,
}

#[contractevent]
pub struct AdminApplied {
    #[topic]
    pub id: u64,
}

#[contractevent]
pub struct AdminCancelled {
    #[topic]
    pub id: u64,
}

/// A proposal voided by a later freeze, unfreeze or recovery (or whose
/// guardian proposer was removed) was closed.
#[contractevent]
pub struct AdminStale {
    #[topic]
    pub id: u64,
}

/// Freezing set every tracked allowance to zero.
#[contractevent]
pub struct AllowancesRevoked {
    pub count: u32,
}

#[contractevent]
pub struct AdminVetoed {
    #[topic]
    pub id: u64,
    pub guardian: BytesN<32>,
}

#[contractevent]
pub struct LimitsTightened {
    pub limits: Limits,
}

#[contractevent]
pub struct ContactRemoved {
    pub contact: Address,
}

#[contractevent]
pub struct Disallowed {
    pub contract: Address,
}

#[contractevent]
pub struct ScheduledPaid {
    #[topic]
    pub id: u64,
    pub asset: Address,
    pub to: Address,
    pub amount: i128,
}

#[contractevent]
pub struct ScheduleCancelled {
    #[topic]
    pub id: u64,
}

#[contractevent]
pub struct InheritanceStarted {
    pub guardian: BytesN<32>,
    pub executable_after: u64,
}

#[contractevent]
pub struct InheritanceVetoed {}

#[contractevent]
pub struct InheritancePaid {
    #[topic]
    pub asset: Address,
    pub amount: i128,
    pub heir: Address,
}

#[contractevent]
pub struct Heartbeat {}
