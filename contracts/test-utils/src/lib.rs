//! Test helpers for Lifeboat contracts (native tests only, never in Wasm):
//!
//! - [`MockSep40`]: a SEP-40 oracle (Reflector-shaped) with settable prices.
//! - [`MockRedStone`]: a RedStone-shaped adapter with settable prices.
//! - [`Guardian`]: an ML-DSA-65 key that signs Lifeboat action digests.
//! - [`Passkey`]: a software WebAuthn passkey (secp256r1) that produces
//!   OpenZeppelin `WebAuthnSigData`, exactly like a browser would.
//! - [`Ed25519Key`]: an Ed25519 key (freeze-only key, second owner device).
#![allow(clippy::new_without_default)]

use base64::Engine;
use fips204::ml_dsa_65;
use fips204::traits::{KeyGen, SerDes, Signer};
use soroban_sdk::{
    contract, contractimpl, contracttype, Address, Bytes, BytesN, Env, String, Symbol, U256,
};
use stellar_accounts::verifiers::webauthn::WebAuthnSigData;

// ---- mock SEP-40 oracle -----------------------------------------------------

#[contracttype]
#[derive(Clone, Debug, PartialEq, Eq)]
pub enum OracleAsset {
    Stellar(Address),
    Other(Symbol),
}

#[contracttype]
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct PriceData {
    pub price: i128,
    pub timestamp: u64,
}

#[contracttype]
#[derive(Clone)]
enum MockKey {
    Decimals,
    Price(OracleAsset),
    Panic,
}

/// A SEP-40 oracle whose prices tests set directly.
#[contract]
pub struct MockSep40;

#[contractimpl]
impl MockSep40 {
    pub fn __constructor(env: Env, decimals: u32) {
        env.storage().instance().set(&MockKey::Decimals, &decimals);
    }
    pub fn set_price(env: Env, asset: OracleAsset, price: i128, timestamp: u64) {
        env.storage()
            .instance()
            .set(&MockKey::Price(asset), &PriceData { price, timestamp });
    }
    pub fn clear_price(env: Env, asset: OracleAsset) {
        env.storage().instance().remove(&MockKey::Price(asset));
    }
    /// Makes every read trap, to simulate a broken oracle.
    pub fn set_panic(env: Env, on: bool) {
        env.storage().instance().set(&MockKey::Panic, &on);
    }
    pub fn decimals(env: Env) -> u32 {
        Self::maybe_panic(&env);
        env.storage().instance().get(&MockKey::Decimals).unwrap()
    }
    pub fn lastprice(env: Env, asset: OracleAsset) -> Option<PriceData> {
        Self::maybe_panic(&env);
        env.storage().instance().get(&MockKey::Price(asset))
    }
    fn maybe_panic(env: &Env) {
        if env
            .storage()
            .instance()
            .get(&MockKey::Panic)
            .unwrap_or(false)
        {
            panic!("oracle down");
        }
    }
}

// ---- mock RedStone adapter --------------------------------------------------

#[contracttype]
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct RedStonePriceData {
    pub package_timestamp: u64,
    pub price: U256,
    pub write_timestamp: u64,
}

#[contracttype]
#[derive(Clone)]
enum RsKey {
    Feed(String),
}

#[contract]
pub struct MockRedStone;

#[contractimpl]
impl MockRedStone {
    /// `price` uses the feed's decimals (8 on testnet); `timestamp_ms` in ms.
    pub fn set_price(env: Env, feed_id: String, price: u128, timestamp_ms: u64) {
        let d = RedStonePriceData {
            package_timestamp: timestamp_ms,
            price: U256::from_u128(&env, price),
            write_timestamp: timestamp_ms,
        };
        env.storage().instance().set(&RsKey::Feed(feed_id), &d);
    }
    pub fn read_price_data_for_feed(env: Env, feed_id: String) -> RedStonePriceData {
        env.storage()
            .instance()
            .get(&RsKey::Feed(feed_id))
            .expect("feed missing")
    }
}

// ---- guardians (ML-DSA-65) ----------------------------------------------------

pub const ML_DSA_CONTEXT: &[u8] = b"nido-mldsa-v1";

/// An ML-DSA-65 guardian key, derived from a 32-byte seed.
pub struct Guardian {
    pub pk: [u8; 1952],
    sk: ml_dsa_65::PrivateKey,
}

impl Guardian {
    pub fn from_seed(seed: [u8; 32]) -> Self {
        let (pk, sk) = ml_dsa_65::KG::keygen_from_seed(&seed);
        Guardian {
            pk: pk.into_bytes(),
            sk,
        }
    }

    pub fn public_key(&self, env: &Env) -> BytesN<1952> {
        BytesN::from_array(env, &self.pk)
    }

    /// `sha256(public_key)`, the guardian's on-chain identity.
    pub fn key_hash(&self, env: &Env) -> BytesN<32> {
        env.crypto()
            .sha256(&Bytes::from_array(env, &self.pk))
            .into()
    }

    /// Signs a 32-byte digest (deterministic, context `nido-mldsa-v1`).
    pub fn sign_digest(&self, digest: &[u8; 32]) -> [u8; 3309] {
        self.sk
            .try_sign_with_seed(&[0u8; 32], digest, ML_DSA_CONTEXT)
            .expect("sign")
    }
}

// ---- Ed25519 ---------------------------------------------------------------------

pub struct Ed25519Key {
    sk: ed25519_dalek::SigningKey,
}

impl Ed25519Key {
    pub fn from_seed(seed: [u8; 32]) -> Self {
        Ed25519Key {
            sk: ed25519_dalek::SigningKey::from_bytes(&seed),
        }
    }
    pub fn public_key(&self, env: &Env) -> BytesN<32> {
        BytesN::from_array(env, &self.sk.verifying_key().to_bytes())
    }
    pub fn sign(&self, env: &Env, msg: &[u8]) -> BytesN<64> {
        use ed25519_dalek::Signer as _;
        BytesN::from_array(env, &self.sk.sign(msg).to_bytes())
    }
}

// ---- software passkey (WebAuthn over secp256r1) ------------------------------------

pub struct Passkey {
    sk: p256::ecdsa::SigningKey,
}

impl Passkey {
    pub fn from_seed(seed: [u8; 32]) -> Self {
        Passkey {
            sk: p256::ecdsa::SigningKey::from_bytes(&seed.into()).expect("valid scalar"),
        }
    }

    /// 65-byte uncompressed SEC-1 public key.
    pub fn public_key(&self, env: &Env) -> BytesN<65> {
        let point = self.sk.verifying_key().to_encoded_point(false);
        let mut out = [0u8; 65];
        out.copy_from_slice(point.as_bytes());
        BytesN::from_array(env, &out)
    }

    /// Produces what a browser returns from `navigator.credentials.get` with
    /// `challenge = digest`: authenticator data with UP and UV set, the
    /// client data JSON, and a low-S signature over
    /// `sha256(authenticatorData || sha256(clientDataJSON))`.
    pub fn sign(&self, env: &Env, digest: &[u8; 32]) -> WebAuthnSigData {
        use p256::ecdsa::signature::Signer as _;
        use sha2::{Digest, Sha256};
        let sha256 = |d: &[u8]| -> [u8; 32] { Sha256::digest(d).into() };

        let mut auth_data = std::vec::Vec::from([0u8; 32]); // rpIdHash (unchecked on-chain)
        auth_data.push(0x05); // UP | UV
        auth_data.extend_from_slice(&[0, 0, 0, 1]); // sign count
        let challenge = base64::engine::general_purpose::URL_SAFE_NO_PAD.encode(digest);
        let client_data = std::format!(
            "{{\"type\":\"webauthn.get\",\"challenge\":\"{challenge}\",\"origin\":\"https://lifeboat.test\",\"crossOrigin\":false}}"
        );
        let mut msg = auth_data.clone();
        msg.extend_from_slice(&sha256(client_data.as_bytes()));
        let sig: p256::ecdsa::Signature = self.sk.sign(&msg);
        let sig = sig.normalize_s().unwrap_or(sig);
        let mut sig_bytes = [0u8; 64];
        sig_bytes.copy_from_slice(&sig.to_bytes());
        WebAuthnSigData {
            signature: BytesN::from_array(env, &sig_bytes),
            authenticator_data: Bytes::from_slice(env, &auth_data),
            client_data: Bytes::from_slice(env, client_data.as_bytes()),
        }
    }
}

extern crate std;
