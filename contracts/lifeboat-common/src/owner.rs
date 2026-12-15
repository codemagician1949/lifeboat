//! Owner-key signature verification, shared by the account (in
//! `__check_auth`), the vault (two-key withdrawals) and the factory
//! (deploy needs the owner's signature over the full config).

use soroban_sdk::{BytesN, Env};
use stellar_accounts::verifiers::webauthn;

use crate::types::{Error, OwnerKey, OwnerProof};

/// Verifies `proof` by `key` over a 32-byte `digest`.
/// - Passkey: OpenZeppelin's WebAuthn verifier (challenge = digest).
/// - Ed25519: a plain signature over the digest.
///
/// Traps on a bad signature; returns `WrongProofType` on a key/proof mismatch.
pub fn verify(
    e: &Env,
    key: &OwnerKey,
    digest: &BytesN<32>,
    proof: &OwnerProof,
) -> Result<(), Error> {
    match (key, proof) {
        (OwnerKey::Passkey(pk), OwnerProof::Passkey(data)) => {
            webauthn::verify(e, &digest.clone().into(), pk, data);
            Ok(())
        }
        (OwnerKey::Ed25519(pk), OwnerProof::Ed25519(sig)) => {
            e.crypto().ed25519_verify(pk, &digest.clone().into(), sig);
            Ok(())
        }
        _ => Err(Error::WrongProofType),
    }
}
