//! # Lifeboat vault
//!
//! Where a guardian's rescue sends the money. It is deliberately slow and
//! hard to spend:
//!
//! - **Two keys to withdraw**: the offline ML-DSA-65 *recovery key* (from
//!   the printed Recovery Kit) plus the owner's passkey, or, if the owner
//!   enabled it, the recovery key plus one guardian. No instant path, and
//!   never the phone alone: a thief with the unlocked phone gets nothing.
//! - **Inheritance switch**: after 180 days without owner activity, the
//!   recovery key + one guardian can pay the committed heir, or a guardian
//!   alone can start a 30-day, owner-vetoable claim that pays only the heir.
//! - **One clock with the account**: once the owner links their Lifeboat
//!   account (`link_account`), the vault counts the owner as active whenever
//!   the account does, so everyday use keeps the vault's switch from firing.
//!   A linked account can only make the owner look *more* recently active:
//!   if it can't be read, the vault falls back to its own clock.
//!
//! Every signature covers
//! `sha256("LIFEBOAT-VAULT-v1" || network_id || XDR(vault) || XDR(action) || nonce || expiry)`.
#![no_std]

use lifeboat_common::{
    owner,
    policy::{elapsed, DAY},
    types::*,
};
use soroban_sdk::{
    contract, contractevent, contractimpl, contracttype, panic_with_error, token::TokenClient,
    xdr::ToXdr, Address, Bytes, BytesN, Env, Symbol, Vec,
};

pub const DOMAIN: &[u8; 17] = b"LIFEBOAT-VAULT-v1";
pub const ML_DSA_CONTEXT: &[u8; 13] = b"nido-mldsa-v1";
pub const INACTIVITY: u64 = 180 * DAY;
pub const INHERITANCE_WAIT: u64 = 30 * DAY;
const BUMP_TO: u32 = 120 * 17_280;
const BUMP_WHEN_BELOW: u32 = 90 * 17_280;

#[contracttype]
#[derive(Clone)]
enum Key {
    Config,
    LastActivity,
    Nonce(BytesN<32>),
    Claim,
    /// The owner's Lifeboat account, whose activity also counts as the owner's.
    Account,
}

#[contracttype]
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct VaultClaim {
    pub started_at: u64,
    pub executable_after: u64,
}

#[contractevent]
pub struct VaultWithdrawn {
    #[topic]
    pub asset: Address,
    pub to: Address,
    pub amount: i128,
    pub with_owner: bool,
}

#[contractevent]
pub struct VaultHeirSet {
    pub heir: Option<Address>,
}

#[contractevent]
pub struct VaultAccountLinked {
    pub account: Option<Address>,
}

#[contractevent]
pub struct VaultInheritanceStarted {
    pub executable_after: u64,
}

#[contractevent]
pub struct VaultInheritanceVetoed {}

#[contractevent]
pub struct VaultInheritancePaid {
    #[topic]
    pub asset: Address,
    pub amount: i128,
    pub heir: Address,
}

#[contract]
pub struct LifeboatVault;

fn bump(e: &Env) {
    e.storage().instance().extend_ttl(BUMP_WHEN_BELOW, BUMP_TO);
}

fn cfg(e: &Env) -> VaultConfig {
    e.storage()
        .instance()
        .get(&Key::Config)
        .expect("initialized")
}

fn now(e: &Env) -> u64 {
    e.ledger().timestamp()
}

/// The vault's own clock: owner-signed vault actions only.
fn own_activity(e: &Env) -> u64 {
    e.storage().instance().get(&Key::LastActivity).unwrap_or(0)
}

fn linked_account(e: &Env) -> Option<Address> {
    e.storage().instance().get(&Key::Account)
}

/// The linked account's `last_owner_activity`, or 0 if it can't be read
/// (archived, broken or not a Lifeboat). Never later than now.
fn account_activity(e: &Env, account: &Address) -> u64 {
    match e.try_invoke_contract::<Status, soroban_sdk::Error>(
        account,
        &Symbol::new(e, "status"),
        Vec::new(e),
    ) {
        Ok(Ok(s)) => s.last_owner_activity.min(now(e)),
        _ => 0,
    }
}

/// When the owner was last active: the later of the vault's own clock and
/// the linked account's. Taking the maximum means a linked account can only
/// hold the inheritance switch back, never bring it forward.
fn last_activity(e: &Env) -> u64 {
    let own = own_activity(e);
    match linked_account(e) {
        Some(a) => own.max(account_activity(e, &a)),
        None => own,
    }
}

/// A claim is void once the owner was active after it started.
fn claim_is_live(e: &Env, claim: &VaultClaim) -> bool {
    last_activity(e) <= claim.started_at
}

fn touch(e: &Env) {
    e.storage().instance().set(&Key::LastActivity, &now(e));
}

/// The digest every vault signer signs.
pub fn digest(e: &Env, action: &VaultAction, nonce: u64, expiry_ledger: u32) -> BytesN<32> {
    let mut m = Bytes::from_array(e, DOMAIN);
    m.extend_from_array(&e.ledger().network_id().to_array());
    m.append(&e.current_contract_address().to_xdr(e));
    m.append(&action.clone().to_xdr(e));
    m.extend_from_array(&nonce.to_be_bytes());
    m.extend_from_array(&expiry_ledger.to_be_bytes());
    e.crypto().sha256(&m).into()
}

fn consume_nonce(e: &Env, who: &BytesN<32>, nonce: u64, expiry_ledger: u32) -> Result<(), Error> {
    if e.ledger().sequence() > expiry_ledger {
        return Err(Error::SignatureExpired);
    }
    let k = Key::Nonce(who.clone());
    let last: u64 = e.storage().persistent().get(&k).unwrap_or(0);
    if nonce <= last {
        return Err(Error::StaleNonce);
    }
    e.storage().persistent().set(&k, &nonce);
    e.storage()
        .persistent()
        .extend_ttl(&k, BUMP_WHEN_BELOW, BUMP_TO);
    Ok(())
}

/// Verifies an ML-DSA-65 signature by a key whose hash is in `allowed`.
fn verify_mldsa(
    e: &Env,
    allowed: &Vec<BytesN<32>>,
    action: &VaultAction,
    sig: &GuardianSig,
) -> Result<BytesN<32>, Error> {
    let pk: Bytes = sig.public_key.clone().into();
    let who: BytesN<32> = e.crypto().sha256(&pk).into();
    if !allowed.contains(&who) {
        return Err(Error::UnknownGuardian);
    }
    consume_nonce(e, &who, sig.nonce, sig.expiry_ledger)?;
    let d = digest(e, action, sig.nonce, sig.expiry_ledger);
    e.crypto().ml_dsa_65_verify(
        &sig.public_key,
        &d.into(),
        &sig.signature,
        &Bytes::from_array(e, ML_DSA_CONTEXT),
    );
    Ok(who)
}

fn verify_owner(
    e: &Env,
    c: &VaultConfig,
    action: &VaultAction,
    a: &OwnerApproval,
) -> Result<(), Error> {
    // Nonces for the owner key are keyed by the hash of its XDR.
    let who: BytesN<32> = e.crypto().sha256(&c.owner.clone().to_xdr(e)).into();
    consume_nonce(e, &who, a.nonce, a.expiry_ledger)?;
    owner::verify(
        e,
        &c.owner,
        &digest(e, action, a.nonce, a.expiry_ledger),
        &a.proof,
    )?;
    touch(e);
    Ok(())
}

fn recovery_set(e: &Env, c: &VaultConfig) -> Vec<BytesN<32>> {
    Vec::from_array(e, [c.recovery_key.clone()])
}

/// Recovery key + (owner, or a guardian if enabled). Returns true if the owner signed.
fn two_keys(
    e: &Env,
    c: &VaultConfig,
    action: &VaultAction,
    recovery: &GuardianSig,
    second: &SecondKey,
) -> Result<bool, Error> {
    verify_mldsa(e, &recovery_set(e, c), action, recovery)?;
    match second {
        SecondKey::Owner(a) => {
            verify_owner(e, c, action, a)?;
            Ok(true)
        }
        SecondKey::Guardian(g) => {
            if !c.recovery_with_guardian {
                return Err(Error::NotAllowed);
            }
            verify_mldsa(e, &c.guardians, action, g)?;
            Ok(false)
        }
    }
}

fn pay_all(e: &Env, assets: &Vec<Address>, heir: &Address) {
    let me = e.current_contract_address();
    for asset in assets.iter() {
        let t = TokenClient::new(e, &asset);
        let bal = t.balance(&me);
        if bal > 0 {
            t.transfer(&me, heir, &bal);
            VaultInheritancePaid {
                asset,
                amount: bal,
                heir: heir.clone(),
            }
            .publish(e);
        }
    }
}

#[contractimpl]
impl LifeboatVault {
    pub fn __constructor(e: Env, config: VaultConfig) {
        if config.guardians.len() > 3 {
            panic_with_error!(&e, Error::InvalidConfig);
        }
        e.storage().instance().set(&Key::Config, &config);
        touch(&e);
        bump(&e);
    }

    /// Withdraw with two keys: the offline recovery key plus the owner's
    /// passkey (any destination), or plus a guardian if enabled at setup.
    /// The guardian path pays only the linked Lifeboat account, so a guardian
    /// (even one holding the Recovery Kit) can never choose where money goes.
    pub fn withdraw(
        e: Env,
        asset: Address,
        to: Address,
        amount: i128,
        recovery: GuardianSig,
        second: SecondKey,
    ) -> Result<(), Error> {
        bump(&e);
        if amount <= 0 {
            return Err(Error::InvalidAmount);
        }
        let c = cfg(&e);
        let action = VaultAction::Withdraw(asset.clone(), to.clone(), amount);
        let with_owner = two_keys(&e, &c, &action, &recovery, &second)?;
        if !with_owner && linked_account(&e).as_ref() != Some(&to) {
            return Err(Error::NotAllowed);
        }
        TokenClient::new(&e, &asset).transfer(&e.current_contract_address(), &to, &amount);
        VaultWithdrawn {
            asset,
            to,
            amount,
            with_owner,
        }
        .publish(&e);
        Ok(())
    }

    /// Change the heir: needs the recovery key and the owner.
    pub fn set_heir(
        e: Env,
        heir: Option<Address>,
        recovery: GuardianSig,
        owner_ok: OwnerApproval,
    ) -> Result<(), Error> {
        bump(&e);
        let mut c = cfg(&e);
        let action = VaultAction::SetHeir(heir.clone());
        two_keys(&e, &c, &action, &recovery, &SecondKey::Owner(owner_ok))?;
        c.heir = heir.clone();
        e.storage().instance().set(&Key::Config, &c);
        VaultHeirSet { heir }.publish(&e);
        Ok(())
    }

    /// Owner: prove activity (resets the inheritance clock and voids a claim).
    pub fn heartbeat(e: Env, owner_ok: OwnerApproval) -> Result<(), Error> {
        bump(&e);
        let c = cfg(&e);
        verify_owner(&e, &c, &VaultAction::Heartbeat, &owner_ok)
    }

    /// Owner: count this Lifeboat account's activity as the owner's, so
    /// everyday use of the account keeps the vault's inheritance clock fresh.
    /// The account must name this vault as its rescue vault. `None` unlinks.
    pub fn link_account(
        e: Env,
        account: Option<Address>,
        owner_ok: OwnerApproval,
    ) -> Result<(), Error> {
        bump(&e);
        let c = cfg(&e);
        if let Some(a) = &account {
            let ac = e.try_invoke_contract::<Config, soroban_sdk::Error>(
                a,
                &Symbol::new(&e, "config"),
                Vec::new(&e),
            );
            match ac {
                Ok(Ok(ac)) if ac.vault == e.current_contract_address() => {}
                _ => return Err(Error::NotThisVault),
            }
        }
        verify_owner(
            &e,
            &c,
            &VaultAction::LinkAccount(account.clone()),
            &owner_ok,
        )?;
        match &account {
            Some(a) => e.storage().instance().set(&Key::Account, a),
            None => e.storage().instance().remove(&Key::Account),
        }
        VaultAccountLinked { account }.publish(&e);
        Ok(())
    }

    /// After 180 days of owner inactivity: recovery key + one guardian pay
    /// the committed heir now.
    pub fn inherit_now(
        e: Env,
        assets: Vec<Address>,
        recovery: GuardianSig,
        guardian: GuardianSig,
    ) -> Result<(), Error> {
        bump(&e);
        let c = cfg(&e);
        let heir = c.heir.clone().ok_or(Error::NoHeir)?;
        if !elapsed(now(&e), last_activity(&e), INACTIVITY) {
            return Err(Error::OwnerStillActive);
        }
        let action = VaultAction::InheritNow(assets.clone());
        verify_mldsa(&e, &recovery_set(&e, &c), &action, &recovery)?;
        verify_mldsa(&e, &c.guardians, &action, &guardian)?;
        pay_all(&e, &assets, &heir);
        Ok(())
    }

    /// After 180 days of owner inactivity: a guardian alone starts a 30-day
    /// claim that the owner can veto.
    pub fn start_inheritance(e: Env, guardian: GuardianSig) -> Result<(), Error> {
        bump(&e);
        let c = cfg(&e);
        c.heir.as_ref().ok_or(Error::NoHeir)?;
        // A claim the owner's activity voided doesn't block a new one.
        let old: Option<VaultClaim> = e.storage().instance().get(&Key::Claim);
        if old.is_some_and(|o| claim_is_live(&e, &o)) {
            return Err(Error::ClaimExists);
        }
        let t = now(&e);
        if !elapsed(t, last_activity(&e), INACTIVITY) {
            return Err(Error::OwnerStillActive);
        }
        verify_mldsa(&e, &c.guardians, &VaultAction::StartInheritance, &guardian)?;
        let claim = VaultClaim {
            started_at: t,
            executable_after: t + INHERITANCE_WAIT,
        };
        e.storage().instance().set(&Key::Claim, &claim);
        VaultInheritanceStarted {
            executable_after: claim.executable_after,
        }
        .publish(&e);
        Ok(())
    }

    /// Owner: stop a claim.
    pub fn veto_inheritance(e: Env, owner_ok: OwnerApproval) -> Result<(), Error> {
        bump(&e);
        let c = cfg(&e);
        if !e.storage().instance().has(&Key::Claim) {
            return Err(Error::NoClaim);
        }
        verify_owner(&e, &c, &VaultAction::VetoInheritance, &owner_ok)?;
        e.storage().instance().remove(&Key::Claim);
        VaultInheritanceVetoed {}.publish(&e);
        Ok(())
    }

    /// Anyone: after the 30-day wait, pay the heir (void if the owner acted).
    pub fn execute_inheritance(e: Env, assets: Vec<Address>) -> Result<(), Error> {
        bump(&e);
        let claim: VaultClaim = e
            .storage()
            .instance()
            .get(&Key::Claim)
            .ok_or(Error::NoClaim)?;
        if !claim_is_live(&e, &claim) {
            return Err(Error::OwnerStillActive);
        }
        if now(&e) < claim.executable_after {
            return Err(Error::TooEarly);
        }
        let heir = cfg(&e).heir.ok_or(Error::NoHeir)?;
        pay_all(&e, &assets, &heir);
        Ok(())
    }

    pub fn config(e: Env) -> VaultConfig {
        cfg(&e)
    }

    /// When the owner was last active (the later of the vault's own clock
    /// and the linked account's). The 180 days count from here.
    pub fn last_activity(e: Env) -> u64 {
        last_activity(&e)
    }

    /// The vault's own clock alone (owner-signed vault actions).
    pub fn own_activity(e: Env) -> u64 {
        own_activity(&e)
    }

    /// The linked Lifeboat account, if any.
    pub fn account(e: Env) -> Option<Address> {
        linked_account(&e)
    }

    pub fn claim(e: Env) -> Option<VaultClaim> {
        e.storage().instance().get(&Key::Claim)
    }

    pub fn nonce(e: Env, signer: BytesN<32>) -> u64 {
        e.storage()
            .persistent()
            .get(&Key::Nonce(signer))
            .unwrap_or(0)
    }

    /// Helper for clients: the digest to sign for `action`.
    pub fn action_digest(
        e: Env,
        action: VaultAction,
        nonce: u64,
        expiry_ledger: u32,
    ) -> BytesN<32> {
        digest(&e, &action, nonce, expiry_ledger)
    }
}

#[cfg(test)]
mod test;
