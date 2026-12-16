//! # Lifeboat factory
//!
//! Deploys Lifeboat accounts at predictable addresses, safely:
//!
//! - `salt = sha256(XDR(first owner key) || sha256(XDR(config)))`, so the
//!   address commits to the **whole** initial config (guardians, vault,
//!   caps, delays, heir), not just the owner key.
//! - `deploy` also needs the first owner key's signature over
//!   `sha256("LIFEBOAT-DEPLOY-v1" || network_id || XDR(factory) || sha256(XDR(config)))`.
//!
//! Without both, an attacker who knows a victim's passkey public key could
//! deploy the victim's predictable account first with the attacker's vault
//! and guardians (a front-running takeover).
//!
//! The factory keeps **no admin, upgrade or pause power** over what it
//! deploys: it has no admin functions, and accounts never reference it.
//! It only records *when* each account was deployed (`deployed_at`).
#![no_std]

use lifeboat_common::{
    owner,
    types::{Config, Error, OwnerProof},
};
use soroban_sdk::{
    contract, contractevent, contractimpl, contracttype, xdr::ToXdr, Address, Bytes, BytesN, Env,
};

pub const DOMAIN: &[u8; 18] = b"LIFEBOAT-DEPLOY-v1";

#[contracttype]
#[derive(Clone)]
enum Key {
    AccountWasm,
    /// When an account was deployed by this factory (read by the scam radar
    /// to tell real, established Lifeboats from fresh ones).
    Deployed(Address),
}

const DAY_LEDGERS: u32 = 17_280;
const REGISTRY_TTL: u32 = 365 * DAY_LEDGERS;

#[contractevent]
pub struct AccountDeployed {
    #[topic]
    pub account: Address,
    pub config_hash: BytesN<32>,
}

#[contract]
pub struct LifeboatFactory;

fn config_hash(e: &Env, c: &Config) -> BytesN<32> {
    e.crypto().sha256(&c.clone().to_xdr(e)).into()
}

fn salt(e: &Env, c: &Config) -> Result<BytesN<32>, Error> {
    let first = c.owners.get(0).ok_or(Error::InvalidConfig)?;
    let mut b = first.to_xdr(e);
    b.extend_from_array(&config_hash(e, c).to_array());
    Ok(e.crypto().sha256(&b).into())
}

#[contractimpl]
impl LifeboatFactory {
    /// Fixes the account Wasm hash for the factory's whole life.
    pub fn __constructor(e: Env, account_wasm: BytesN<32>) {
        e.storage().instance().set(&Key::AccountWasm, &account_wasm);
        e.storage().instance().extend_ttl(90 * 17_280, 120 * 17_280);
    }

    /// The digest the first owner key signs to authorize a deploy.
    pub fn deploy_digest(e: Env, config: Config) -> BytesN<32> {
        let mut m = Bytes::from_array(&e, DOMAIN);
        m.extend_from_array(&e.ledger().network_id().to_array());
        m.append(&e.current_contract_address().to_xdr(&e));
        m.extend_from_array(&config_hash(&e, &config).to_array());
        e.crypto().sha256(&m).into()
    }

    /// The address `deploy(config, ..)` will produce.
    pub fn address_for(e: Env, config: Config) -> Result<Address, Error> {
        Ok(e.deployer()
            .with_current_contract(salt(&e, &config)?)
            .deployed_address())
    }

    /// Deploys an account with `config`. Traps unless `owner_proof` is the
    /// first owner key's signature over `deploy_digest(config)`.
    pub fn deploy(e: Env, config: Config, owner_proof: OwnerProof) -> Result<Address, Error> {
        e.storage().instance().extend_ttl(90 * 17_280, 120 * 17_280);
        let first = config.owners.get(0).ok_or(Error::InvalidConfig)?;
        let digest = Self::deploy_digest(e.clone(), config.clone());
        owner::verify(&e, &first, &digest, &owner_proof)?;
        let wasm: BytesN<32> = e.storage().instance().get(&Key::AccountWasm).expect("wasm");
        let account = e
            .deployer()
            .with_current_contract(salt(&e, &config)?)
            .deploy_contract(
                soroban_sdk::ContractExecutable::Wasm(wasm),
                (config.clone(),),
            );
        let key = Key::Deployed(account.clone());
        e.storage().persistent().set(&key, &e.ledger().timestamp());
        e.storage()
            .persistent()
            .extend_ttl(&key, REGISTRY_TTL, REGISTRY_TTL);
        AccountDeployed {
            account: account.clone(),
            config_hash: config_hash(&e, &config),
        }
        .publish(&e);
        Ok(account)
    }

    /// When `account` was deployed by this factory, or `None` if it wasn't.
    /// A record only; it gives the factory no power over the account.
    pub fn deployed_at(e: Env, account: Address) -> Option<u64> {
        let key = Key::Deployed(account);
        let t: Option<u64> = e.storage().persistent().get(&key);
        if t.is_some() {
            e.storage()
                .persistent()
                .extend_ttl(&key, REGISTRY_TTL / 2, REGISTRY_TTL);
        }
        t
    }

    pub fn account_wasm(e: Env) -> BytesN<32> {
        e.storage().instance().get(&Key::AccountWasm).expect("wasm")
    }
}

#[cfg(test)]
mod test;
