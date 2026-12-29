//! # Lifeboat account
//!
//! A Stellar smart account with an undo window. Money can leave it in
//! exactly five ways, and every destination was chosen by the owner:
//!
//! 1. **Instant**: an owner-signed transfer within the rolling 24h USD cap
//!    (`__check_auth`, see `auth.rs`).
//! 2. **Queued**: an owner-created transfer, executed after its delay tier
//!    unless vetoed (`queue` / `execute`), or released early by guardians
//!    (`guardian_approve`), unchanged.
//! 3. **Scheduled**: a recurring payment committed through the delayed admin
//!    path (`pay_scheduled`).
//! 4. **Rescue**: started by a guardian, paying only the committed vault.
//! 5. **Inheritance**: after 180 days of owner inactivity plus a 30-day
//!    owner-vetoable wait, paying only the committed heir.
//!
//! A guardian can block, delay, rescue or release, but never pick a
//! destination or an amount. Freeze stops every exit except rescue: it also
//! revokes every allowance the account gave, and voids the owner's pending
//! admin proposals.
#![no_std]

mod auth;
mod events;
pub mod guardian;
pub mod storage;
pub use auth::owner_digest;
pub use lifeboat_common::{policy, types};

#[cfg(test)]
mod test;
#[cfg(test)]
mod test_props;

use soroban_sdk::{
    auth::{Context, CustomAccountInterface},
    contract, contractimpl,
    crypto::Hash,
    panic_with_error,
    token::TokenClient,
    Address, BytesN, Env, MuxedAddress, Symbol, Vec,
};

use crate::policy::{elapsed, DAY};
use crate::types::*;

/// A queued transfer can be executed for 7 days after its wait ends.
pub const EXECUTION_WINDOW: u64 = 7 * DAY;
/// Early approval is blocked this long after any freeze or unfreeze.
pub const EARLY_APPROVAL_COOLDOWN: u64 = DAY;
/// Owner inactivity before a guardian may start inheritance.
pub const INACTIVITY: u64 = 180 * DAY;
/// Owner-vetoable wait between starting and paying inheritance.
pub const INHERITANCE_WAIT: u64 = 30 * DAY;
pub const MAX_GUARDIANS: u32 = 3;
pub const MAX_OWNERS: u32 = 3;

#[contract]
pub struct LifeboatAccount;

fn require_owner(e: &Env) {
    e.current_contract_address().require_auth();
}

fn now(e: &Env) -> u64 {
    e.ledger().timestamp()
}

fn ok_or_panic<T>(e: &Env, r: Result<T, Error>) -> T {
    match r {
        Ok(v) => v,
        Err(err) => panic_with_error!(e, err),
    }
}

fn validate_config(c: &Config) -> Result<(), Error> {
    if c.owners.is_empty() || c.owners.len() > MAX_OWNERS {
        return Err(Error::InvalidConfig);
    }
    if c.guardians.is_empty() || c.guardians.len() > MAX_GUARDIANS {
        return Err(Error::InvalidConfig);
    }
    for (i, g) in c.guardians.iter().enumerate() {
        if c.guardians.first_index_of(&g) != Some(i as u32) {
            return Err(Error::InvalidConfig);
        }
    }
    if !c.limits.p().is_valid() {
        return Err(Error::InvalidLimits);
    }
    Ok(())
}

/// How long each kind of change waits before it can be applied.
pub fn admin_delay(change: &AdminChange) -> u64 {
    match change {
        AdminChange::AddContact(_) => DAY,
        AdminChange::Unfreeze => 3 * DAY,
        AdminChange::RemoveGuardian(_) | AdminChange::Recovery(_) => 7 * DAY,
        _ => 2 * DAY,
    }
}

fn pay(e: &Env, asset: &Address, to: &Address, amount: i128) {
    TokenClient::new(e, asset).transfer(&e.current_contract_address(), to, &amount);
}

/// Pays a queued transfer to exactly the destination the owner signed,
/// including a muxed id (an anchor's memo) if there was one.
fn pay_transfer(e: &Env, tr: &PendingTransfer) {
    match storage::muxed_to(e, tr.id) {
        Some(s) => TokenClient::new(e, &tr.asset).transfer(
            &e.current_contract_address(),
            MuxedAddress::from_string(&s),
            &tr.amount,
        ),
        None => pay(e, &tr.asset, &tr.to, tr.amount),
    }
}

fn new_proposal(e: &Env, change: AdminChange, proposer: Proposer) -> Result<u64, Error> {
    let id = storage::new_proposal_id(e);
    let t = now(e);
    let apply_after = t + admin_delay(&change);
    let by_guardian = matches!(proposer, Proposer::Guardian(_));
    let p = Proposal {
        id,
        change: change.clone(),
        proposer,
        created_at: t,
        apply_after,
        status: ProposalStatus::Pending,
    };
    if !storage::open_proposal(e, id) {
        return Err(Error::TooManyOpen);
    }
    storage::set_proposal(e, &p);
    storage::set_proposal_epochs(e, id);
    events::AdminProposed {
        id,
        change,
        by_guardian,
        apply_after,
    }
    .publish(e);
    Ok(id)
}

fn validate_change(e: &Env, cfg: &Config, change: &AdminChange) -> Result<(), Error> {
    match change {
        AdminChange::SetLimits(l) if !l.p().is_valid() => Err(Error::InvalidLimits),
        AdminChange::AddGuardian(h) if cfg.guardians.contains(h) => Err(Error::DuplicateGuardian),
        AdminChange::AddGuardian(_) if cfg.guardians.len() >= MAX_GUARDIANS => {
            Err(Error::TooManyGuardians)
        }
        AdminChange::RemoveGuardian(h) if !cfg.guardians.contains(h) => Err(Error::UnknownGuardian),
        AdminChange::RemoveGuardian(_) if cfg.guardians.len() <= 1 => Err(Error::LastGuardian),
        AdminChange::AddSchedule(s) if s.amount <= 0 || s.interval < DAY => {
            Err(Error::InvalidAmount)
        }
        AdminChange::Recovery(owners) if owners.is_empty() || owners.len() > MAX_OWNERS => {
            Err(Error::InvalidConfig)
        }
        AdminChange::Unfreeze if !storage::is_frozen(e) => Err(Error::NotFrozen),
        _ => Ok(()),
    }
}

/// Why a pending proposal can no longer be applied, if it can't:
/// - any proposal made before a recovery replaced the owner keys;
/// - an owner proposal made before the latest freeze or unfreeze (a phone
///   that was robbed or coerced can't leave changes queued behind a freeze);
/// - a guardian proposal whose guardian has since been removed.
fn stale_reason(e: &Env, cfg: &Config, p: &Proposal) -> Option<Error> {
    let (freeze_ep, owner_ep) = storage::proposal_epochs(e, p.id);
    if owner_ep != storage::owner_epoch(e) {
        return Some(Error::ProposalStale);
    }
    match &p.proposer {
        Proposer::Owner if freeze_ep != storage::freeze_epoch(e) => Some(Error::ProposalStale),
        Proposer::Guardian(h) if !cfg.guardians.contains(h) => Some(Error::ProposerNotGuardian),
        _ => None,
    }
}

/// Freezes the account (if it isn't already) and revokes every allowance
/// it has given, so no spender can draw on one while frozen. A token that
/// refuses the revoke can't block the freeze.
fn freeze_now(e: &Env, by: u32) {
    storage::set_frozen(e, true);
    let me = e.current_contract_address();
    let spenders = storage::spenders(e);
    let seq = e.ledger().sequence();
    let mut n = 0u32;
    for (token, spender) in spenders.iter() {
        if TokenClient::new(e, &token)
            .try_approve(&me, &spender, &0, &seq)
            .is_ok()
        {
            n += 1;
        }
    }
    storage::clear_spenders(e);
    if n > 0 {
        events::AllowancesRevoked { count: n }.publish(e);
    }
    events::Frozen { by }.publish(e);
}

#[contractimpl]
impl LifeboatAccount {
    /// Initializes the account. The factory calls this with the config the
    /// owner signed; the account has no other initializer.
    pub fn __constructor(e: Env, config: Config) {
        ok_or_panic(&e, validate_config(&config));
        storage::set_config(&e, &config);
        storage::touch_activity(&e);
        storage::bump_instance(&e);
    }

    // =====================================================================
    // Exit 2: queued transfers
    // =====================================================================

    /// Owner: queue a transfer that is over the instant cap. It waits its
    /// delay tier (24h / 48h / 72h by USD value; unpriced waits 72h).
    /// `to` may be a plain address or a muxed one (`M…`/`W…`, e.g. an
    /// anchor's deposit address with a memo id). It is paid exactly as given.
    pub fn queue(e: Env, asset: Address, to: MuxedAddress, amount: i128) -> Result<u64, Error> {
        require_owner(&e);
        storage::bump_instance(&e);
        if storage::is_frozen(&e) {
            return Err(Error::Frozen);
        }
        if amount <= 0 {
            return Err(Error::InvalidAmount);
        }
        let cfg = storage::config(&e);
        let usd = auth::usd_value(&e, &cfg.price_guard, &asset, amount);
        let delay = cfg.limits.p().delay_for(usd);
        let id = storage::new_transfer_id(&e);
        let t = now(&e);
        if to.id().is_some() {
            storage::set_muxed_to(&e, id, &to.to_strkey());
        }
        let to = to.address();
        let tr = PendingTransfer {
            id,
            asset: asset.clone(),
            to: to.clone(),
            amount,
            usd,
            created_at: t,
            executable_after: t + delay,
            expires_at: t + delay + EXECUTION_WINDOW,
            status: TransferStatus::Pending,
        };
        if !storage::open_transfer(&e, id) {
            return Err(Error::TooManyOpen);
        }
        storage::set_transfer(&e, &tr);
        events::Queued {
            id,
            asset,
            to,
            amount,
            usd,
            executable_after: tr.executable_after,
        }
        .publish(&e);
        Ok(id)
    }

    /// Anyone: execute a queued transfer once its wait is over (the keeper
    /// does this for owners who opt in). Blocked while frozen.
    pub fn execute(e: Env, id: u64) -> Result<(), Error> {
        storage::bump_instance(&e);
        let mut tr = storage::transfer(&e, id).ok_or(Error::NoSuchTransfer)?;
        if tr.status != TransferStatus::Pending {
            return Err(Error::NotPending);
        }
        if storage::is_frozen(&e) {
            return Err(Error::Frozen);
        }
        let t = now(&e);
        if t < tr.executable_after {
            return Err(Error::TooEarly);
        }
        if t > tr.expires_at {
            return Err(Error::Expired);
        }
        tr.status = TransferStatus::Executed;
        storage::set_transfer(&e, &tr);
        storage::close_transfer(&e, id);
        pay_transfer(&e, &tr);
        events::Executed {
            id,
            asset: tr.asset,
            to: tr.to,
            amount: tr.amount,
            early: false,
        }
        .publish(&e);
        Ok(())
    }

    /// Owner: cancel a queued transfer.
    pub fn cancel(e: Env, id: u64) -> Result<(), Error> {
        require_owner(&e);
        Self::close_pending(&e, id, TransferStatus::Cancelled)?;
        events::Cancelled { id }.publish(&e);
        Ok(())
    }

    /// Guardian: veto a queued transfer.
    pub fn veto(e: Env, id: u64, sig: GuardianSig) -> Result<(), Error> {
        let cfg = storage::config(&e);
        let who = guardian::verify(&e, &cfg.guardians, &GuardianAction::Veto(id), &sig)?;
        Self::close_pending(&e, id, TransferStatus::Vetoed)?;
        events::Vetoed { id, guardian: who }.publish(&e);
        Ok(())
    }

    /// Guardian(s): release a queued transfer now, unchanged. Needs 2
    /// guardians above `two_guardian_above` (or if unpriced), and is blocked
    /// for 24h after any freeze or unfreeze.
    pub fn guardian_approve(e: Env, id: u64, sigs: Vec<GuardianSig>) -> Result<(), Error> {
        storage::bump_instance(&e);
        let cfg = storage::config(&e);
        let mut tr = storage::transfer(&e, id).ok_or(Error::NoSuchTransfer)?;
        if tr.status != TransferStatus::Pending {
            return Err(Error::NotPending);
        }
        if storage::is_frozen(&e) {
            return Err(Error::Frozen);
        }
        let t = now(&e);
        if let Some(changed) = storage::freeze_changed_at(&e) {
            if !elapsed(t, changed, EARLY_APPROVAL_COOLDOWN) {
                return Err(Error::EarlyApprovalBlocked);
            }
        }
        if t > tr.expires_at {
            return Err(Error::Expired);
        }
        let needed = cfg.limits.p().guardians_for_early_release(tr.usd);
        let who = guardian::verify_many(
            &e,
            &cfg.guardians,
            &GuardianAction::Approve(id),
            &sigs,
            needed,
        )?;
        tr.status = TransferStatus::Executed;
        storage::set_transfer(&e, &tr);
        storage::close_transfer(&e, id);
        pay_transfer(&e, &tr);
        events::EarlyApproved { id, guardians: who }.publish(&e);
        events::Executed {
            id,
            asset: tr.asset,
            to: tr.to,
            amount: tr.amount,
            early: true,
        }
        .publish(&e);
        Ok(())
    }

    // =====================================================================
    // Freeze, unfreeze, rescue (exit 4)
    // =====================================================================

    /// Owner, guardian or freeze-only key: stop every exit except rescue.
    pub fn freeze(e: Env, by: FreezeAuth) -> Result<(), Error> {
        storage::bump_instance(&e);
        let cfg = storage::config(&e);
        let code = match by {
            FreezeAuth::Owner => {
                require_owner(&e);
                0
            }
            FreezeAuth::Guardian(sig) => {
                guardian::verify(&e, &cfg.guardians, &GuardianAction::Freeze, &sig)?;
                1
            }
            FreezeAuth::FreezeKey(sig) => {
                let key = cfg.freeze_key.ok_or(Error::NoFreezeKey)?;
                guardian::verify_freeze_key(&e, &key, &sig)?;
                2
            }
        };
        freeze_now(&e, code);
        Ok(())
    }

    /// Owner plus one guardian: unfreeze now. (Owner alone: propose
    /// `AdminChange::Unfreeze`, which waits 72h and any guardian can veto.)
    pub fn unfreeze(e: Env, sig: GuardianSig) -> Result<(), Error> {
        require_owner(&e);
        storage::bump_instance(&e);
        if !storage::is_frozen(&e) {
            return Err(Error::NotFrozen);
        }
        let cfg = storage::config(&e);
        guardian::verify(&e, &cfg.guardians, &GuardianAction::Unfreeze, &sig)?;
        storage::set_frozen(&e, false);
        events::Unfrozen {
            with_guardian: true,
        }
        .publish(&e);
        Ok(())
    }

    /// Guardian: move the full balance of each listed asset to the committed
    /// vault, and freeze. The guardian chooses *which assets*, never where.
    pub fn rescue(e: Env, sig: GuardianSig, assets: Vec<Address>) -> Result<(), Error> {
        storage::bump_instance(&e);
        let cfg = storage::config(&e);
        guardian::verify(
            &e,
            &cfg.guardians,
            &GuardianAction::Rescue(assets.clone()),
            &sig,
        )?;
        let me = e.current_contract_address();
        for asset in assets.iter() {
            let bal = TokenClient::new(&e, &asset).balance(&me);
            if bal > 0 {
                pay(&e, &asset, &cfg.vault, bal);
                events::Rescued {
                    asset,
                    amount: bal,
                    vault: cfg.vault.clone(),
                }
                .publish(&e);
            }
        }
        if !storage::is_frozen(&e) {
            freeze_now(&e, 1);
        }
        Ok(())
    }

    // =====================================================================
    // Admin queue: loosen slowly
    // =====================================================================

    /// Owner: propose a change that loosens protection. It waits (24h for a
    /// contact, 48h for most, 7 days to remove a guardian, 72h to unfreeze
    /// alone), every guardian is alerted, and any guardian can veto.
    pub fn propose(e: Env, change: AdminChange) -> Result<u64, Error> {
        require_owner(&e);
        storage::bump_instance(&e);
        if matches!(change, AdminChange::Recovery(_)) {
            return Err(Error::WrongProposer);
        }
        let cfg = storage::config(&e);
        validate_change(&e, &cfg, &change)?;
        new_proposal(&e, change, Proposer::Owner)
    }

    /// Guardian: propose new owner keys when the owner lost every device.
    /// Waits 7 days; the owner can cancel it from any device.
    pub fn propose_recovery(e: Env, owners: Vec<OwnerKey>, sig: GuardianSig) -> Result<u64, Error> {
        storage::bump_instance(&e);
        let cfg = storage::config(&e);
        let change = AdminChange::Recovery(owners.clone());
        validate_change(&e, &cfg, &change)?;
        let who = guardian::verify(
            &e,
            &cfg.guardians,
            &GuardianAction::ProposeRecovery(owners),
            &sig,
        )?;
        new_proposal(&e, change, Proposer::Guardian(who))
    }

    /// Owner: cancel any pending proposal (including a guardian's recovery).
    pub fn cancel_proposal(e: Env, id: u64) -> Result<(), Error> {
        require_owner(&e);
        Self::close_proposal(&e, id, ProposalStatus::Cancelled)?;
        events::AdminCancelled { id }.publish(&e);
        Ok(())
    }

    /// Anyone: close a pending proposal that can no longer apply (made
    /// before a later freeze, unfreeze or recovery, or its guardian proposer
    /// was removed), so it stops taking an open slot.
    pub fn drop_stale(e: Env, id: u64) -> Result<(), Error> {
        storage::bump_instance(&e);
        let p = storage::proposal(&e, id).ok_or(Error::NoSuchProposal)?;
        if p.status != ProposalStatus::Pending {
            return Err(Error::ProposalNotPending);
        }
        let cfg = storage::config(&e);
        if stale_reason(&e, &cfg, &p).is_none() {
            return Err(Error::ProposalNotStale);
        }
        Self::close_proposal(&e, id, ProposalStatus::Stale)?;
        events::AdminStale { id }.publish(&e);
        Ok(())
    }

    /// Guardian: veto a pending proposal. A guardian can't veto its own
    /// removal (so a rogue guardian can't lock the account), and only the
    /// owner can stop a recovery.
    pub fn veto_proposal(e: Env, id: u64, sig: GuardianSig) -> Result<(), Error> {
        let cfg = storage::config(&e);
        let p = storage::proposal(&e, id).ok_or(Error::NoSuchProposal)?;
        let who = guardian::verify(&e, &cfg.guardians, &GuardianAction::VetoAdmin(id), &sig)?;
        match &p.change {
            AdminChange::RemoveGuardian(h) if *h == who => {
                return Err(Error::GuardianCannotVetoOwnRemoval)
            }
            AdminChange::Recovery(_) => return Err(Error::WrongProposer),
            _ => {}
        }
        Self::close_proposal(&e, id, ProposalStatus::Vetoed)?;
        events::AdminVetoed { id, guardian: who }.publish(&e);
        Ok(())
    }

    /// Anyone: apply a proposal once its delay has passed. An upgrade also
    /// needs a guardian's ML-DSA approval. While frozen, only an unfreeze or
    /// a recovery can be applied.
    pub fn apply(e: Env, id: u64, upgrade_approval: Option<GuardianSig>) -> Result<(), Error> {
        storage::bump_instance(&e);
        let mut p = storage::proposal(&e, id).ok_or(Error::NoSuchProposal)?;
        if p.status != ProposalStatus::Pending {
            return Err(Error::ProposalNotPending);
        }
        if !elapsed(now(&e), p.created_at, admin_delay(&p.change)) {
            return Err(Error::TooEarly);
        }
        let frozen = storage::is_frozen(&e);
        if frozen && !matches!(p.change, AdminChange::Unfreeze | AdminChange::Recovery(_)) {
            return Err(Error::Frozen);
        }
        let mut cfg = storage::config(&e);
        // Re-check against the current config and security state: either
        // may have changed since the proposal was made.
        if let Some(err) = stale_reason(&e, &cfg, &p) {
            return Err(err);
        }
        validate_change(&e, &cfg, &p.change)?;
        p.status = ProposalStatus::Applied;
        storage::set_proposal(&e, &p);
        storage::close_proposal(&e, id);
        match p.change.clone() {
            AdminChange::SetLimits(l) => cfg.limits = l,
            AdminChange::AddContact(a) => storage::add_contact(&e, &a),
            AdminChange::AddGuardian(h) => cfg.guardians.push_back(h),
            AdminChange::RemoveGuardian(h) => {
                let i = cfg
                    .guardians
                    .first_index_of(&h)
                    .ok_or(Error::UnknownGuardian)?;
                cfg.guardians.remove(i);
            }
            AdminChange::SetVault(a) => cfg.vault = a,
            AdminChange::SetHeir(h) => cfg.heir = h,
            AdminChange::SetAllowed(c, f, on) => storage::set_allowed(&e, &c, &f, on),
            AdminChange::SetPriceGuard(a) => cfg.price_guard = a,
            AdminChange::SetFreezeKey(k) => cfg.freeze_key = k,
            AdminChange::AddSchedule(spec) => {
                let sid = storage::new_schedule_id(&e);
                if !storage::open_schedule(&e, sid) {
                    return Err(Error::TooManyOpen);
                }
                storage::set_schedule(
                    &e,
                    &Schedule {
                        id: sid,
                        spec,
                        next_due: now(&e),
                    },
                );
            }
            AdminChange::Upgrade(hash) => {
                let sig = upgrade_approval.ok_or(Error::UpgradeNeedsGuardian)?;
                guardian::verify(
                    &e,
                    &cfg.guardians,
                    &GuardianAction::ApproveUpgrade(id),
                    &sig,
                )?;
                events::AdminApplied { id }.publish(&e);
                e.deployer()
                    .update_current_contract(soroban_sdk::ContractExecutable::Wasm(hash));
                return Ok(());
            }
            AdminChange::Recovery(owners) => {
                cfg.owners = owners;
                // New owner keys: nothing the old keys left queued applies.
                storage::bump_owner_epoch(&e);
            }
            AdminChange::Unfreeze => {
                storage::set_frozen(&e, false);
                events::Unfrozen {
                    with_guardian: false,
                }
                .publish(&e);
            }
        }
        storage::set_config(&e, &cfg);
        events::AdminApplied { id }.publish(&e);
        Ok(())
    }

    // =====================================================================
    // Tighten instantly
    // =====================================================================

    /// Owner: lower limits or lengthen delays, effective now ("travel mode").
    /// Anything that loosens a single field is refused: use `propose`.
    pub fn tighten(e: Env, limits: Limits) -> Result<(), Error> {
        require_owner(&e);
        storage::bump_instance(&e);
        let mut cfg = storage::config(&e);
        if !cfg.limits.p().is_tightening(&limits.p()) {
            return Err(Error::NotTightening);
        }
        cfg.limits = limits.clone();
        storage::set_config(&e, &cfg);
        events::LimitsTightened { limits }.publish(&e);
        Ok(())
    }

    /// Owner: remove a contact, effective now.
    pub fn remove_contact(e: Env, contact: Address) {
        require_owner(&e);
        storage::bump_instance(&e);
        storage::remove_contact(&e, &contact);
        events::ContactRemoved { contact }.publish(&e);
    }

    /// Owner: take a (contract, function) pair off the allowlist, effective now.
    pub fn disallow(e: Env, contract: Address, function: Symbol) {
        require_owner(&e);
        storage::bump_instance(&e);
        storage::set_allowed(&e, &contract, &function, false);
        events::Disallowed { contract }.publish(&e);
    }

    /// Owner: stop a scheduled payment, effective now.
    pub fn cancel_schedule(e: Env, id: u64) -> Result<(), Error> {
        require_owner(&e);
        storage::bump_instance(&e);
        storage::schedule(&e, id).ok_or(Error::NoSuchSchedule)?;
        storage::close_schedule(&e, id);
        events::ScheduleCancelled { id }.publish(&e);
        Ok(())
    }

    /// Owner: prove activity (resets the inheritance clock).
    pub fn heartbeat(e: Env) {
        require_owner(&e);
        storage::bump_instance(&e);
        storage::touch_activity(&e);
        events::Heartbeat {}.publish(&e);
    }

    // =====================================================================
    // Exit 3: scheduled payments
    // =====================================================================

    /// Anyone: pay a scheduled payment that is due. Blocked while frozen.
    /// Missed periods are not paid in a burst: the next one is due one
    /// interval after this payment.
    pub fn pay_scheduled(e: Env, id: u64) -> Result<(), Error> {
        storage::bump_instance(&e);
        if storage::is_frozen(&e) {
            return Err(Error::Frozen);
        }
        let mut s = storage::schedule(&e, id).ok_or(Error::NoSuchSchedule)?;
        let t = now(&e);
        if t < s.next_due {
            return Err(Error::NotDue);
        }
        let next = s.next_due.saturating_add(s.spec.interval);
        s.next_due = if next > t {
            next
        } else {
            t.saturating_add(s.spec.interval)
        };
        storage::set_schedule(&e, &s);
        pay(&e, &s.spec.asset, &s.spec.to, s.spec.amount);
        events::ScheduledPaid {
            id,
            asset: s.spec.asset,
            to: s.spec.to,
            amount: s.spec.amount,
        }
        .publish(&e);
        Ok(())
    }

    // =====================================================================
    // Exit 5: inheritance
    // =====================================================================

    /// Guardian: after 180 days without owner activity, start paying the
    /// committed heir. Pays after 30 more days unless the owner acts.
    pub fn start_inheritance(e: Env, sig: GuardianSig) -> Result<(), Error> {
        storage::bump_instance(&e);
        let cfg = storage::config(&e);
        cfg.heir.as_ref().ok_or(Error::NoHeir)?;
        // A claim the owner's activity voided doesn't block a new one.
        if storage::claim(&e).is_some_and(|c| storage::last_activity(&e) <= c.started_at) {
            return Err(Error::ClaimExists);
        }
        let t = now(&e);
        if !elapsed(t, storage::last_activity(&e), INACTIVITY) {
            return Err(Error::OwnerStillActive);
        }
        let who = guardian::verify(&e, &cfg.guardians, &GuardianAction::StartInheritance, &sig)?;
        let claim = InheritanceClaim {
            started_at: t,
            executable_after: t + INHERITANCE_WAIT,
            started_by: who.clone(),
        };
        storage::set_claim(&e, Some(&claim));
        events::InheritanceStarted {
            guardian: who,
            executable_after: claim.executable_after,
        }
        .publish(&e);
        Ok(())
    }

    /// Owner: stop an inheritance claim.
    pub fn veto_inheritance(e: Env) -> Result<(), Error> {
        require_owner(&e);
        storage::bump_instance(&e);
        storage::claim(&e).ok_or(Error::NoClaim)?;
        storage::set_claim(&e, None);
        events::InheritanceVetoed {}.publish(&e);
        Ok(())
    }

    /// Anyone: after the 30-day wait, move the listed assets to the heir.
    /// Void if the owner was active after the claim started. Blocked while frozen.
    pub fn execute_inheritance(e: Env, assets: Vec<Address>) -> Result<(), Error> {
        storage::bump_instance(&e);
        let claim = storage::claim(&e).ok_or(Error::NoClaim)?;
        if storage::is_frozen(&e) {
            return Err(Error::Frozen);
        }
        if storage::last_activity(&e) > claim.started_at {
            return Err(Error::OwnerStillActive);
        }
        if now(&e) < claim.executable_after {
            return Err(Error::TooEarly);
        }
        let cfg = storage::config(&e);
        let heir = cfg.heir.ok_or(Error::NoHeir)?;
        let me = e.current_contract_address();
        for asset in assets.iter() {
            let bal = TokenClient::new(&e, &asset).balance(&me);
            if bal > 0 {
                pay(&e, &asset, &heir, bal);
                events::InheritancePaid {
                    asset,
                    amount: bal,
                    heir: heir.clone(),
                }
                .publish(&e);
            }
        }
        Ok(())
    }

    // =====================================================================
    // Views
    // =====================================================================

    pub fn config(e: Env) -> Config {
        storage::config(&e)
    }

    pub fn status(e: Env) -> Status {
        let cfg = storage::config(&e);
        let t = now(&e);
        let instant = storage::ring(&e, storage::Bucket::Instant).total(t);
        let contact = storage::ring(&e, storage::Bucket::Contact).total(t);
        Status {
            frozen: storage::is_frozen(&e),
            freeze_changed_at: storage::freeze_changed_at(&e).unwrap_or(0),
            instant_spent_24h: instant,
            contact_spent_24h: contact,
            instant_left: (cfg.limits.instant_cap - instant).max(0),
            contact_left: (cfg.limits.contact_cap - contact).max(0),
            open_transfers: storage::open_transfers(&e).len(),
            open_proposals: storage::open_proposals(&e).len(),
            last_owner_activity: storage::last_activity(&e),
            inheritance_after: storage::claim(&e).map(|c| c.executable_after),
        }
    }

    /// Open queued transfers.
    pub fn pending(e: Env) -> Vec<PendingTransfer> {
        let mut out = Vec::new(&e);
        for id in storage::open_transfers(&e).iter() {
            if let Some(t) = storage::transfer(&e, id) {
                out.push_back(t);
            }
        }
        out
    }

    pub fn inheritance(e: Env) -> Option<InheritanceClaim> {
        storage::claim(&e)
    }

    pub fn get_transfer(e: Env, id: u64) -> Option<PendingTransfer> {
        storage::transfer(&e, id)
    }

    /// The muxed destination (M... strkey) of a queued transfer, if it was
    /// queued to one, e.g. an anchor cash-out with a memo id.
    pub fn muxed_to(e: Env, id: u64) -> Option<soroban_sdk::String> {
        storage::muxed_to(&e, id)
    }

    /// Open admin proposals.
    pub fn admin_pending(e: Env) -> Vec<Proposal> {
        let mut out = Vec::new(&e);
        for id in storage::open_proposals(&e).iter() {
            if let Some(p) = storage::proposal(&e, id) {
                out.push_back(p);
            }
        }
        out
    }

    /// True if a pending proposal can no longer be applied (see `drop_stale`).
    pub fn is_stale(e: Env, id: u64) -> bool {
        let cfg = storage::config(&e);
        storage::proposal(&e, id).is_some_and(|p| {
            p.status == ProposalStatus::Pending && stale_reason(&e, &cfg, &p).is_some()
        })
    }

    /// (token, spender) allowances this account has given and a freeze
    /// would revoke.
    pub fn allowances(e: Env) -> Vec<(Address, Address)> {
        storage::spenders(&e)
    }

    pub fn get_proposal(e: Env, id: u64) -> Option<Proposal> {
        storage::proposal(&e, id)
    }

    pub fn schedules(e: Env) -> Vec<Schedule> {
        let mut out = Vec::new(&e);
        for id in storage::open_schedules(&e).iter() {
            if let Some(s) = storage::schedule(&e, id) {
                out.push_back(s);
            }
        }
        out
    }

    /// (instant, contact) USD spent in the rolling 24h window.
    pub fn spent_24h(e: Env) -> (i128, i128) {
        let t = now(&e);
        (
            storage::ring(&e, storage::Bucket::Instant).total(t),
            storage::ring(&e, storage::Bucket::Contact).total(t),
        )
    }

    pub fn is_contact(e: Env, who: Address) -> bool {
        storage::contact_active(&e, &who)
    }

    pub fn is_allowed(e: Env, contract: Address, function: Symbol) -> bool {
        storage::allowed(&e, &contract, &function)
    }

    /// The last nonce a guardian (by key hash) or the freeze key used.
    pub fn nonce(e: Env, signer: BytesN<32>) -> u64 {
        storage::nonce(&e, &signer)
    }

    /// The digest a guardian must sign for `action` (helper for clients;
    /// the SDK computes the same bytes off-chain).
    pub fn action_digest(
        e: Env,
        action: GuardianAction,
        nonce: u64,
        expiry_ledger: u32,
    ) -> BytesN<32> {
        guardian::action_digest(&e, &action, nonce, expiry_ledger)
    }
}

impl LifeboatAccount {
    fn close_pending(e: &Env, id: u64, status: TransferStatus) -> Result<(), Error> {
        storage::bump_instance(e);
        let mut tr = storage::transfer(e, id).ok_or(Error::NoSuchTransfer)?;
        if tr.status != TransferStatus::Pending {
            return Err(Error::NotPending);
        }
        tr.status = status;
        storage::set_transfer(e, &tr);
        storage::close_transfer(e, id);
        Ok(())
    }

    fn close_proposal(e: &Env, id: u64, status: ProposalStatus) -> Result<(), Error> {
        storage::bump_instance(e);
        let mut p = storage::proposal(e, id).ok_or(Error::NoSuchProposal)?;
        if p.status != ProposalStatus::Pending {
            return Err(Error::ProposalNotPending);
        }
        p.status = status;
        storage::set_proposal(e, &p);
        storage::close_proposal(e, id);
        Ok(())
    }
}

#[contractimpl]
impl CustomAccountInterface for LifeboatAccount {
    type Signature = OwnerSignature;
    type Error = Error;

    fn __check_auth(
        e: Env,
        signature_payload: Hash<32>,
        signature: OwnerSignature,
        auth_contexts: Vec<Context>,
    ) -> Result<(), Error> {
        auth::check_auth(&e, signature_payload, signature, auth_contexts)
    }
}
