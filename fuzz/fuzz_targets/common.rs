// Shared setup for the fuzz targets: one account, one priced token, one
// unpriced token, a passkey owner, one ML-DSA guardian.
use lifeboat_account::{policy::DEFAULT_LIMITS, types::*, LifeboatAccount};
use price_guard::{AssetConfig, PriceGuard, Settings, Source};
use soroban_sdk::{testutils::{Address as _, Ledger}, vec, xdr::ToXdr, Address, BytesN, Env};
use test_utils::{Guardian, Passkey};

pub struct World {
    pub env: Env,
    pub id: Address,
    pub usdc: Address,
    pub junk: Address,
    pub owner: Passkey,
}

pub fn world() -> World {
    let env = Env::default();
    env.cost_estimate().budget().reset_unlimited();
    env.ledger().set_timestamp(1_800_000_000);
    let admin = Address::generate(&env);
    let usdc = env.register_stellar_asset_contract_v2(admin.clone()).address();
    let junk = env.register_stellar_asset_contract_v2(admin).address();
    let guard = env.register(
        PriceGuard,
        (
            Settings { max_age: 600, max_spread_bps: 200 },
            vec![&env, (usdc.clone(), AssetConfig { decimals: 7, sources: vec![&env, Source::Fixed(10_000_000)], min_sources: 1 })],
        ),
    );
    let owner = Passkey::from_seed([9; 32]);
    let g = Guardian::from_seed([1; 32]);
    let cfg = Config {
        owners: vec![&env, OwnerKey::Passkey(owner.public_key(&env))],
        guardians: vec![&env, g.key_hash(&env)],
        freeze_key: None,
        vault: Address::generate(&env),
        heir: None,
        price_guard: guard,
        limits: Limits::from_p(&DEFAULT_LIMITS),
    };
    let id = env.register(LifeboatAccount, (cfg,));
    World { env, id, usdc, junk, owner }
}

pub fn owner_sig(w: &World, payload: &BytesN<32>) -> OwnerSignature {
    let pre = OwnerAuthPreimage { account: w.id.clone(), signature_payload: payload.clone() };
    let d = w.env.crypto().sha256(&pre.to_xdr(&w.env)).to_array();
    OwnerSignature { key: 0, proof: OwnerProof::Passkey(w.owner.sign(&w.env, &d)) }
}
