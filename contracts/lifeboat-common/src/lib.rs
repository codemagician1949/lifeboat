//! Shared Lifeboat building blocks used by the account, the vault and the
//! factory: contract types, the pure policy arithmetic (rolling cap, tiers,
//! tighten/loosen), and the owner-signature verification.
#![no_std]

pub mod owner;
pub mod policy;
pub mod types;
