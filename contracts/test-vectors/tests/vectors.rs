//! Shared test vectors. Each digest below is computed by the *contracts*
//! (registered at fixed testnet addresses with the testnet network id) and
//! compared with `test-vectors/vectors.json`. `packages/sdk/test/vectors.test.ts`
//! recomputes every entry in TypeScript and must get the same bytes.
//!
//! Regenerate after an intentional format change:
//!   UPDATE_VECTORS=1 cargo test -p test-vectors
extern crate std;

use std::{format, string::String, vec::Vec as StdVec};

use lifeboat_account::{owner_digest, LifeboatAccount, LifeboatAccountClient};
use lifeboat_common::types::*;
use lifeboat_factory::{LifeboatFactory, LifeboatFactoryClient};
use lifeboat_vault::{LifeboatVault, LifeboatVaultClient};
use soroban_sdk::{testutils::Ledger, vec, Address, Bytes, BytesN, Env};
use test_utils::{Ed25519Key, Guardian, Passkey};

pub const PASSPHRASE: &str = "Test SDF Network ; September 2015";
pub const ACCOUNT: &str = "CA5EU53L7ERJUXA6RPSL2MFVOPNCKAPOUZ4VKVJC4WQU4ZIPOKC3YN5M";
pub const VAULT: &str = "CDKHTSYVDRAC5LOKOJCUUUB37VVKNZ2YDXLAJBYTKE2EQXGUTE4DUJS5";
pub const FACTORY: &str = "CBIH7Z5BU5JCRHKGNGPNB2VO467AXGC4QEW32SOFHB35VCJE46NQWZRU";
pub const PRICE_GUARD: &str = "CA7PYEED35GT37U377O4JL4CV7G3UER5FV3T6UOXMGWY5MH3TVODWYE3";
pub const XLM: &str = "CDLZFC3SYJYDZT7K67VZ75HPJVIEUVNIXF47ZG2FB2RMQQVU2HHGCYSC";
pub const USDC: &str = "CBIELTK6YBZJU5UP2WWQEUCYKLPU6AUNZ2BQ4WWFEIE3USCIHMXQDAMA";
pub const RADAR: &str = "CDGMO65JNJQM7XFA342YQ5YQ2D7B6WZIESMKZDADCOXSI2AD6WZSHGQO";
pub const PERSON: &str = "GAUCAYSQQFBPPVJWTAXWIE5GWUDP2QJGTNUAFTN5CYY6KOMO6EWK7SHF";

const NONCE: u64 = 5;
const EXPIRY: u32 = 123_456;

fn hex(b: &[u8]) -> String {
    b.iter().map(|x| format!("{x:02x}")).collect()
}

fn a(e: &Env, s: &str) -> Address {
    Address::from_str(e, s)
}

fn config(e: &Env) -> Config {
    Config {
        owners: vec![
            e,
            OwnerKey::Passkey(Passkey::from_seed([3; 32]).public_key(e)),
            OwnerKey::Ed25519(Ed25519Key::from_seed([4; 32]).public_key(e)),
        ],
        guardians: vec![
            e,
            Guardian::from_seed([1; 32]).key_hash(e),
            Guardian::from_seed([2; 32]).key_hash(e),
        ],
        freeze_key: Some(Ed25519Key::from_seed([5; 32]).public_key(e)),
        vault: a(e, VAULT),
        heir: Some(a(e, PERSON)),
        price_guard: a(e, PRICE_GUARD),
        limits: Limits::from_p(&lifeboat_common::policy::DEFAULT_LIMITS),
    }
}

fn compute() -> StdVec<(String, String)> {
    let e = Env::default();
    e.cost_estimate().budget().reset_unlimited();
    let nid: [u8; 32] = e
        .crypto()
        .sha256(&Bytes::from_slice(&e, PASSPHRASE.as_bytes()))
        .to_array();
    e.ledger().set_network_id(nid);

    let g1 = Guardian::from_seed([1; 32]);
    let cfg = config(&e);
    let acct = LifeboatAccountClient::new(
        &e,
        &e.register_at(&a(&e, ACCOUNT), LifeboatAccount, (cfg.clone(),)),
    );
    let vault = LifeboatVaultClient::new(
        &e,
        &e.register_at(
            &a(&e, VAULT),
            LifeboatVault,
            (VaultConfig {
                owner: OwnerKey::Passkey(Passkey::from_seed([3; 32]).public_key(&e)),
                recovery_key: Guardian::from_seed([6; 32]).key_hash(&e),
                guardians: cfg.guardians.clone(),
                recovery_with_guardian: false,
                heir: Some(a(&e, PERSON)),
            },),
        ),
    );
    let factory = LifeboatFactoryClient::new(
        &e,
        &e.register_at(
            &a(&e, FACTORY),
            LifeboatFactory,
            (BytesN::from_array(&e, &[7; 32]),),
        ),
    );

    let mut out = StdVec::new();
    let mut put = |k: &str, v: &[u8]| out.push((String::from(k), hex(v)));

    put("network_id", &nid);
    put("guardian1_key_hash", &g1.key_hash(&e).to_array());
    put(
        "passkey_public_key",
        &Passkey::from_seed([3; 32]).public_key(&e).to_array(),
    );
    put(
        "ed25519_public_key",
        &Ed25519Key::from_seed([4; 32]).public_key(&e).to_array(),
    );

    let assets = vec![&e, a(&e, USDC), a(&e, XLM)];
    let actions = [
        ("veto", GuardianAction::Veto(7)),
        ("freeze", GuardianAction::Freeze),
        ("unfreeze", GuardianAction::Unfreeze),
        ("rescue", GuardianAction::Rescue(assets.clone())),
        ("approve", GuardianAction::Approve(9)),
        ("veto_admin", GuardianAction::VetoAdmin(3)),
        ("approve_upgrade", GuardianAction::ApproveUpgrade(4)),
        (
            "propose_recovery",
            GuardianAction::ProposeRecovery(cfg.owners.clone()),
        ),
        ("start_inheritance", GuardianAction::StartInheritance),
    ];
    for (name, act) in actions {
        put(
            &format!("action.{name}"),
            &acct.action_digest(&act, &NONCE, &EXPIRY).to_array(),
        );
    }
    // ML-DSA-65, deterministic (rnd = 0), context "nido-mldsa-v1": hash of the signature.
    let veto = acct
        .action_digest(&GuardianAction::Veto(7), &NONCE, &EXPIRY)
        .to_array();
    let sig = g1.sign_digest(&veto);
    put(
        "mldsa.veto_signature_sha256",
        &e.crypto().sha256(&Bytes::from_slice(&e, &sig)).to_array(),
    );

    let payload = BytesN::from_array(&e, &[9; 32]);
    let od = e.as_contract(&acct.address, || owner_digest(&e, &payload));
    put("owner_digest", &od.to_array());

    let vactions = [
        (
            "withdraw",
            VaultAction::Withdraw(a(&e, USDC), a(&e, PERSON), 1_234_567),
        ),
        ("set_heir_some", VaultAction::SetHeir(Some(a(&e, PERSON)))),
        ("set_heir_none", VaultAction::SetHeir(None)),
        ("heartbeat", VaultAction::Heartbeat),
        ("start_inheritance", VaultAction::StartInheritance),
        ("veto_inheritance", VaultAction::VetoInheritance),
        ("inherit_now", VaultAction::InheritNow(assets)),
        (
            "link_account_some",
            VaultAction::LinkAccount(Some(a(&e, ACCOUNT))),
        ),
        ("link_account_none", VaultAction::LinkAccount(None)),
    ];
    for (name, act) in vactions {
        put(
            &format!("vault.{name}"),
            &vault.action_digest(&act, &NONCE, &EXPIRY).to_array(),
        );
    }

    put("deploy_digest", &factory.deploy_digest(&cfg).to_array());

    let radar = e.register_at(
        &a(&e, RADAR),
        scam_radar::ScamRadar,
        (scam_radar::RadarConfig {
            factory: a(&e, FACTORY),
            price_guard: a(&e, PRICE_GUARD),
            assets: vec![&e, a(&e, USDC)],
        },),
    );
    let commitment = BytesN::from_array(&e, &[0x11; 32]);
    let (rd, jd, (msg, scope)) = e.as_contract(&radar, || {
        (
            scam_radar::report_digest(&e, &a(&e, ACCOUNT), 7, EXPIRY),
            scam_radar::join_digest(&e, &a(&e, ACCOUNT), &commitment, EXPIRY),
            scam_radar::anon_signals(&e, &a(&e, PERSON)),
        )
    });
    put("radar.report", &rd.to_array());
    put("radar.join", &jd.to_array());
    put("radar.zk_message_hash", &msg.to_array());
    put("radar.zk_scope_hash", &scope.to_array());
    out
}

fn render(v: &[(String, String)]) -> String {
    let body: StdVec<String> = v
        .iter()
        .map(|(k, h)| format!("  \"{k}\": \"{h}\""))
        .collect();
    format!("{{\n{}\n}}\n", body.join(",\n"))
}

#[test]
fn sdk_and_contracts_agree_on_every_digest() {
    let path = concat!(
        env!("CARGO_MANIFEST_DIR"),
        "/../../test-vectors/vectors.json"
    );
    let fresh = render(&compute());
    if std::env::var("UPDATE_VECTORS").is_ok() {
        std::fs::write(path, &fresh).unwrap();
        return;
    }
    let committed = std::fs::read_to_string(path)
        .expect("run UPDATE_VECTORS=1 cargo test -p test-vectors once");
    assert_eq!(
        committed, fresh,
        "contract digests changed: the SDK must change too, then regenerate"
    );
}
