//! Guardian (ML-DSA-65) and freeze-key (Ed25519) signatures.
//!
//! The signed message is a 32-byte digest:
//!
//! ```text
//! msg = SHA-256( "LIFEBOAT-v1"                 11 bytes, ASCII
//!             || network_id                    32 bytes = SHA-256(network passphrase)
//!             || XDR(ScVal(contract address))
//!             || XDR(ScVal(GuardianAction))    action tag + parameters
//!             || nonce                         u64, big-endian
//!             || expiry_ledger )               u32, big-endian
//! ```
//!
//! The guardian signs `msg` with pure ML-DSA-65 and the context string
//! `nido-mldsa-v1`. That context, the `sha256(public_key)` key binding and
//! the `{ public_key, signature }` pairing follow the shared Starseal /
//! Perch / nido format, so keys made with those tools work here. The domain
//! tag, network id, contract address and action make the digest unusable
//! anywhere else; the per-signer nonce (strictly increasing) and the expiry
//! ledger stop replays. A bad ML-DSA signature traps (CAP-87), so the whole
//! call fails atomically.

use soroban_sdk::{xdr::ToXdr, Bytes, BytesN, Env, Vec};

use crate::storage;
use crate::types::{Error, FreezeKeySig, GuardianAction, GuardianSig};

pub const DOMAIN: &[u8; 11] = b"LIFEBOAT-v1";
pub const ML_DSA_CONTEXT: &[u8; 13] = b"nido-mldsa-v1";

/// The 32-byte digest a guardian or the freeze key signs.
pub fn action_digest(
    e: &Env,
    action: &GuardianAction,
    nonce: u64,
    expiry_ledger: u32,
) -> BytesN<32> {
    let mut msg = Bytes::from_array(e, DOMAIN);
    msg.extend_from_array(&e.ledger().network_id().to_array());
    msg.append(&e.current_contract_address().to_xdr(e));
    msg.append(&action.clone().to_xdr(e));
    msg.extend_from_array(&nonce.to_be_bytes());
    msg.extend_from_array(&expiry_ledger.to_be_bytes());
    e.crypto().sha256(&msg).into()
}

fn check_fresh(e: &Env, who: &BytesN<32>, nonce: u64, expiry_ledger: u32) -> Result<(), Error> {
    if e.ledger().sequence() > expiry_ledger {
        return Err(Error::SignatureExpired);
    }
    if nonce <= storage::nonce(e, who) {
        return Err(Error::StaleNonce);
    }
    Ok(())
}

/// Verifies one guardian signature over `action` and consumes its nonce.
/// Returns the guardian's key hash. Traps if the ML-DSA signature is invalid.
pub fn verify(
    e: &Env,
    guardians: &Vec<BytesN<32>>,
    action: &GuardianAction,
    sig: &GuardianSig,
) -> Result<BytesN<32>, Error> {
    let pk: Bytes = sig.public_key.clone().into();
    let who: BytesN<32> = e.crypto().sha256(&pk).into();
    if !guardians.contains(&who) {
        return Err(Error::UnknownGuardian);
    }
    check_fresh(e, &who, sig.nonce, sig.expiry_ledger)?;
    let digest = action_digest(e, action, sig.nonce, sig.expiry_ledger);
    e.crypto().ml_dsa_65_verify(
        &sig.public_key,
        &digest.into(),
        &sig.signature,
        &Bytes::from_array(e, ML_DSA_CONTEXT),
    );
    storage::set_nonce(e, &who, sig.nonce);
    Ok(who)
}

/// Verifies `needed` signatures from distinct guardians. Returns their hashes.
pub fn verify_many(
    e: &Env,
    guardians: &Vec<BytesN<32>>,
    action: &GuardianAction,
    sigs: &Vec<GuardianSig>,
    needed: u32,
) -> Result<Vec<BytesN<32>>, Error> {
    let mut seen: Vec<BytesN<32>> = Vec::new(e);
    for sig in sigs.iter() {
        let who = verify(e, guardians, action, &sig)?;
        if seen.contains(&who) {
            return Err(Error::DuplicateGuardian);
        }
        seen.push_back(who);
    }
    if seen.len() < needed {
        return Err(Error::NotEnoughGuardians);
    }
    Ok(seen)
}

/// Verifies the freeze-only key's Ed25519 signature over `GuardianAction::Freeze`.
pub fn verify_freeze_key(e: &Env, key: &BytesN<32>, sig: &FreezeKeySig) -> Result<(), Error> {
    check_fresh(e, key, sig.nonce, sig.expiry_ledger)?;
    let digest = action_digest(e, &GuardianAction::Freeze, sig.nonce, sig.expiry_ledger);
    e.crypto()
        .ed25519_verify(key, &digest.into(), &sig.signature);
    storage::set_nonce(e, key, sig.nonce);
    Ok(())
}
