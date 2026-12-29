//! `__check_auth`: **default deny**.
//!
//! 1. The signature must come from one of the owner keys (a WebAuthn passkey
//!    via OpenZeppelin's verifier, or Ed25519), over
//!    `sha256(XDR(OwnerAuthPreimage { account, signature_payload }))`.
//! 2. Every authorization context is then checked on its own:
//!
//! | Context                         | Rule                                                        |
//! |---------------------------------|-------------------------------------------------------------|
//! | this account's own functions    | allowed (each function enforces its own rules)              |
//! | token `transfer(from=us, ..)`   | not frozen; priced; within the instant or contact 24h cap   |
//! | token `approve(from=us, ..)`    | not frozen; full allowance priced and counted against the cap; spender tracked so a freeze revokes it |
//! | SEP-45 `web_auth_verify`        | allowed: an anchor sign-in moves nothing (see below)        |
//! | any other contract function     | only if (contract, function) is allowlisted, not frozen     |
//! | contract creation               | denied                                                      |
//!
//! A transfer that fails here is not lost: the app queues it instead
//! (`queue`), and it waits its delay tier.

use soroban_sdk::{
    auth::{Context, ContractContext},
    contractclient,
    crypto::Hash,
    symbol_short,
    xdr::ToXdr,
    Address, BytesN, Env, MuxedAddress, Symbol, TryFromVal, Val, Vec,
};

use crate::policy::Ring;
use crate::storage::{self, Bucket};
use crate::types::{Config, Error, OwnerAuthPreimage, OwnerSignature};

#[allow(dead_code)]
#[contractclient(name = "PriceGuardClient")]
pub trait PriceGuardInterface {
    fn usd_value(env: Env, asset: Address, amount: i128) -> Option<i128>;
}

/// USD value of `amount` of `asset`, or `None` (= +infinity) if the guard
/// refuses or fails in any way.
pub fn usd_value(e: &Env, guard: &Address, asset: &Address, amount: i128) -> Option<i128> {
    PriceGuardClient::new(e, guard)
        .try_usd_value(asset, &amount)
        .ok()?
        .ok()?
}

/// The digest an owner key signs for a given Soroban auth payload.
pub fn owner_digest(e: &Env, signature_payload: &BytesN<32>) -> BytesN<32> {
    let pre = OwnerAuthPreimage {
        account: e.current_contract_address(),
        signature_payload: signature_payload.clone(),
    };
    e.crypto().sha256(&pre.to_xdr(e)).into()
}

/// Verifies an owner signature. Traps on a bad signature.
pub fn verify_owner(
    e: &Env,
    cfg: &Config,
    payload: &BytesN<32>,
    sig: &OwnerSignature,
) -> Result<(), Error> {
    let key = cfg.owners.get(sig.key).ok_or(Error::UnknownOwnerKey)?;
    lifeboat_common::owner::verify(e, &key, &owner_digest(e, payload), &sig.proof)
}

/// Lazily loaded rolling buckets, written back once at the end.
struct Rings {
    instant: Option<Ring>,
    contact: Option<Ring>,
}

impl Rings {
    fn get(&mut self, e: &Env, b: Bucket) -> &mut Ring {
        let slot = match b {
            Bucket::Instant => &mut self.instant,
            Bucket::Contact => &mut self.contact,
        };
        slot.get_or_insert_with(|| storage::ring(e, b))
    }

    fn save(&self, e: &Env) {
        if let Some(r) = &self.instant {
            storage::set_ring(e, Bucket::Instant, r);
        }
        if let Some(r) = &self.contact {
            storage::set_ring(e, Bucket::Contact, r);
        }
    }
}

pub fn check_auth(
    e: &Env,
    signature_payload: Hash<32>,
    signature: OwnerSignature,
    auth_contexts: Vec<Context>,
) -> Result<(), Error> {
    storage::bump_instance(e);
    let cfg = storage::config(e);
    verify_owner(e, &cfg, &signature_payload.to_bytes(), &signature)?;
    storage::touch_activity(e);

    let me = e.current_contract_address();
    let frozen = storage::is_frozen(e);
    let mut rings = Rings {
        instant: None,
        contact: None,
    };

    for ctx in auth_contexts.iter() {
        match ctx {
            Context::Contract(c) => check_contract_context(e, &cfg, &me, frozen, &c, &mut rings)?,
            Context::CreateContractHostFn(_) | Context::CreateContractWithCtorHostFn(_) => {
                return Err(Error::ContractCreationDenied)
            }
        }
    }
    rings.save(e);
    Ok(())
}

fn check_contract_context(
    e: &Env,
    cfg: &Config,
    me: &Address,
    frozen: bool,
    c: &ContractContext,
    rings: &mut Rings,
) -> Result<(), Error> {
    // The account's own functions carry their own rules (delays, guardian
    // checks, tighten-only, ...). Owner auth is all they ask of us.
    if &c.contract == me {
        return Ok(());
    }
    if c.fn_name == symbol_short!("transfer") {
        return check_transfer(e, cfg, me, frozen, &c.contract, &c.args, rings);
    }
    if c.fn_name == symbol_short!("approve") {
        return check_approve(e, cfg, me, frozen, &c.contract, &c.args, rings);
    }
    // SEP-45 web authentication (signing in to an anchor for a naira
    // cash-out). The call only checks signatures and moves nothing. If the
    // contract tried to move our tokens inside it, that `transfer` would
    // need its own authorization context, which this loop checks on its own.
    if c.fn_name == Symbol::new(e, "web_auth_verify") {
        return Ok(());
    }
    if storage::allowed(e, &c.contract, &c.fn_name) {
        return if frozen { Err(Error::Frozen) } else { Ok(()) };
    }
    Err(Error::NotAllowed)
}

fn arg<T: TryFromVal<Env, Val>>(e: &Env, args: &Vec<Val>, i: u32) -> Result<T, Error> {
    let v = args.get(i).ok_or(Error::BadTransferArgs)?;
    T::try_from_val(e, &v).map_err(|_| Error::BadTransferArgs)
}

/// Accepts a plain address or a muxed one (G…M / W…), and returns the
/// address that actually holds the balance.
fn destination(e: &Env, v: &Val) -> Result<Address, Error> {
    if let Ok(a) = Address::try_from_val(e, v) {
        return Ok(a);
    }
    MuxedAddress::try_from_val(e, v)
        .map(|m| m.address())
        .map_err(|_| Error::BadTransferArgs)
}

fn check_transfer(
    e: &Env,
    cfg: &Config,
    me: &Address,
    frozen: bool,
    token: &Address,
    args: &Vec<Val>,
    rings: &mut Rings,
) -> Result<(), Error> {
    if frozen {
        return Err(Error::Frozen);
    }
    if args.len() != 3 {
        return Err(Error::BadTransferArgs);
    }
    let from: Address = arg(e, args, 0)?;
    if &from != me {
        return Err(Error::TransferNotFromAccount);
    }
    let to = destination(e, &args.get_unchecked(1))?;
    let amount: i128 = arg(e, args, 2)?;
    if amount < 0 {
        return Err(Error::InvalidAmount);
    }
    let usd = usd_value(e, &cfg.price_guard, token, amount).ok_or(Error::Unpriced)?;
    let (bucket, cap) = if storage::contact_active(e, &to) {
        (Bucket::Contact, cfg.limits.contact_cap)
    } else {
        (Bucket::Instant, cfg.limits.instant_cap)
    };
    if !rings
        .get(e, bucket)
        .try_spend(e.ledger().timestamp(), usd, cap)
    {
        return Err(Error::OverInstantCap);
    }
    Ok(())
}

fn check_approve(
    e: &Env,
    cfg: &Config,
    me: &Address,
    frozen: bool,
    token: &Address,
    args: &Vec<Val>,
    rings: &mut Rings,
) -> Result<(), Error> {
    if args.len() != 4 {
        return Err(Error::BadTransferArgs);
    }
    let from: Address = arg(e, args, 0)?;
    if &from != me {
        return Err(Error::TransferNotFromAccount);
    }
    let spender: Address = arg(e, args, 1)?;
    let amount: i128 = arg(e, args, 2)?;
    if amount < 0 {
        return Err(Error::InvalidAmount);
    }
    // Revoking an allowance only reduces risk: always allowed.
    if amount == 0 {
        storage::untrack_spender(e, token, &spender);
        return Ok(());
    }
    if frozen {
        return Err(Error::Frozen);
    }
    // The whole allowance counts as spent now: the spender can pull it at
    // any time without asking us again. An unpriced or huge allowance fails.
    let usd = usd_value(e, &cfg.price_guard, token, amount).ok_or(Error::Unpriced)?;
    if !rings
        .get(e, Bucket::Instant)
        .try_spend(e.ledger().timestamp(), usd, cfg.limits.instant_cap)
    {
        return Err(Error::OverInstantCap);
    }
    // Remember the spender: a freeze sets every tracked allowance to zero,
    // because a spender draws on it without asking this account again.
    if !storage::track_spender(e, token, &spender) {
        return Err(Error::TooManyAllowances);
    }
    Ok(())
}
