//! Factory tests. They deploy the real account Wasm, so run
//! `stellar contract build` first (`make verify` / `bun run verify` does).
extern crate std;

use lifeboat_common::{policy::DEFAULT_LIMITS, types::*};
use price_guard::{AssetConfig, PriceGuard, Settings, Source};
use soroban_sdk::{
    testutils::{Address as _, MockAuth, MockAuthInvoke},
    vec, Address, Env, IntoVal,
};
use test_utils::{Guardian, Passkey};

use crate::{LifeboatFactory, LifeboatFactoryClient};

mod account {
    soroban_sdk::contractimport!(file = "../../target/wasm32v1-none/release/lifeboat_account.wasm");
}

struct S {
    env: Env,
    f: LifeboatFactoryClient<'static>,
    victim: Passkey,
    attacker: Passkey,
    guard: Address,
}

fn setup() -> S {
    let env = Env::default();
    env.cost_estimate().budget().reset_unlimited();
    let wasm = env.deployer().upload_contract_wasm(account::WASM);
    let fid = env.register(LifeboatFactory, (wasm,));
    let guard = env.register(
        PriceGuard,
        (
            Settings {
                max_age: 600,
                max_spread_bps: 200,
            },
            vec![
                &env,
                (
                    Address::generate(&env),
                    AssetConfig {
                        decimals: 7,
                        sources: vec![&env, Source::Fixed(10_000_000)],
                        min_sources: 1,
                    },
                ),
            ],
        ),
    );
    S {
        f: LifeboatFactoryClient::new(&env, &fid),
        env,
        victim: Passkey::from_seed([9; 32]),
        attacker: Passkey::from_seed([4; 32]),
        guard,
    }
}

fn config(s: &S, owner: &Passkey, vault: &Address, guardian_seed: u8) -> Config {
    Config {
        owners: vec![&s.env, OwnerKey::Passkey(owner.public_key(&s.env))],
        guardians: vec![
            &s.env,
            Guardian::from_seed([guardian_seed; 32]).key_hash(&s.env),
        ],
        freeze_key: None,
        vault: vault.clone(),
        heir: None,
        price_guard: s.guard.clone(),
        limits: Limits::from_p(&DEFAULT_LIMITS),
    }
}

fn sign(s: &S, key: &Passkey, c: &Config) -> OwnerProof {
    OwnerProof::Passkey(key.sign(&s.env, &s.f.deploy_digest(c).to_array()))
}

#[test]
fn deploys_at_the_predicted_address_with_the_signed_config() {
    let s = setup();
    let c = config(&s, &s.victim, &Address::generate(&s.env), 1);
    let predicted = s.f.address_for(&c);
    let a = s.f.deploy(&c, &sign(&s, &s.victim, &c));
    assert_eq!(a, predicted);
    // The app's pre-funding check: the deployed config is what the owner signed.
    let deployed = account::Client::new(&s.env, &a).config();
    assert_eq!(deployed.vault, c.vault);
    assert_eq!(deployed.guardians, c.guardians);
}

#[test]
fn front_running_with_victims_key_and_attackers_config_fails() {
    let s = setup();
    let victim_cfg = config(&s, &s.victim, &Address::generate(&s.env), 1);
    let victim_addr = s.f.address_for(&victim_cfg);
    // Attacker: the victim's public key as owner, but the attacker's vault and guardian.
    let evil = config(&s, &s.victim, &Address::generate(&s.env), 99);
    // 1) the attacker can't produce the victim's signature over the evil config
    assert!(s
        .f
        .try_deploy(&evil, &sign(&s, &s.attacker, &evil))
        .is_err());
    // 2) and even a different config maps to a different address
    assert_ne!(s.f.address_for(&evil), victim_addr);
    // 3) a signature over the victim's config can't be reused for the evil one
    assert!(s
        .f
        .try_deploy(&evil, &sign(&s, &s.victim, &victim_cfg))
        .is_err());
    // The victim still gets their account.
    assert_eq!(
        s.f.deploy(&victim_cfg, &sign(&s, &s.victim, &victim_cfg)),
        victim_addr
    );
}

#[test]
fn factory_has_no_authority_over_deployed_accounts() {
    let s = setup();
    let vault = Address::generate(&s.env);
    let c = config(&s, &s.victim, &vault, 1);
    let a = s.f.deploy(&c, &sign(&s, &s.victim, &c));
    let acct = account::Client::new(&s.env, &a);
    // Even if the factory "authorizes" an admin call, the account only
    // accepts its own owner (the account address itself) for admin calls.
    let new_vault = Address::generate(&s.env);
    let change = account::AdminChange::SetVault(new_vault.clone());
    s.env.mock_auths(&[MockAuth {
        address: &s.f.address,
        invoke: &MockAuthInvoke {
            contract: &a,
            fn_name: "propose",
            args: (change.clone(),).into_val(&s.env),
            sub_invokes: &[],
        },
    }]);
    assert!(acct.try_propose(&change).is_err());
    assert_eq!(acct.config().vault, vault);
}

#[test]
fn same_config_cannot_be_deployed_twice() {
    let s = setup();
    let c = config(&s, &s.victim, &Address::generate(&s.env), 1);
    s.f.deploy(&c, &sign(&s, &s.victim, &c));
    assert!(s.f.try_deploy(&c, &sign(&s, &s.victim, &c)).is_err());
}

#[test]
fn records_when_each_account_was_deployed() {
    use soroban_sdk::testutils::Ledger;
    let s = setup();
    s.env.ledger().set_timestamp(1_000_000);
    let c = config(&s, &s.victim, &Address::generate(&s.env), 1);
    let a = s.f.deploy(&c, &sign(&s, &s.victim, &c));
    assert_eq!(s.f.deployed_at(&a), Some(1_000_000));
    // Anything not deployed by this factory has no record.
    assert_eq!(s.f.deployed_at(&Address::generate(&s.env)), None);
}
