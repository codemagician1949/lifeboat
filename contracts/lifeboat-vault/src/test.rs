extern crate std;

use lifeboat_common::{policy::DAY, types::*};
use soroban_sdk::{
    testutils::{Address as _, Ledger},
    token::{StellarAssetClient, TokenClient},
    vec, Address, BytesN, Env,
};
use test_utils::{Guardian, Passkey};

use crate::{LifeboatVault, LifeboatVaultClient};

const USD: i128 = 10_000_000;

struct S {
    env: Env,
    v: LifeboatVaultClient<'static>,
    usdc: Address,
    heir: Address,
    owner: Passkey,
    recovery: Guardian,
    guardian: Guardian,
    stranger: Guardian,
    n: std::cell::Cell<u64>,
}

impl S {
    fn new(recovery_with_guardian: bool) -> S {
        let env = Env::default();
        env.cost_estimate().budget().reset_unlimited();
        env.ledger().set_timestamp(1_800_000_000);
        env.ledger().set_sequence_number(1_000);
        let usdc = env
            .register_stellar_asset_contract_v2(Address::generate(&env))
            .address();
        let owner = Passkey::from_seed([9; 32]);
        let recovery = Guardian::from_seed([50; 32]);
        let guardian = Guardian::from_seed([1; 32]);
        let stranger = Guardian::from_seed([66; 32]);
        let heir = Address::generate(&env);
        let id = env.register(
            LifeboatVault,
            (VaultConfig {
                owner: OwnerKey::Passkey(owner.public_key(&env)),
                recovery_key: recovery.key_hash(&env),
                guardians: vec![&env, guardian.key_hash(&env)],
                recovery_with_guardian,
                heir: Some(heir.clone()),
            },),
        );
        StellarAssetClient::new(&env, &usdc)
            .mock_all_auths()
            .mint(&id, &(10_000 * USD));
        let v = LifeboatVaultClient::new(&env, &id);
        S {
            env,
            v,
            usdc,
            heir,
            owner,
            recovery,
            guardian,
            stranger,
            n: std::cell::Cell::new(0),
        }
    }
    fn next(&self) -> u64 {
        self.n.set(self.n.get() + 1);
        self.n.get()
    }
    fn exp(&self) -> u32 {
        self.env.ledger().sequence() + 100
    }
    fn mldsa(&self, k: &Guardian, a: &VaultAction) -> GuardianSig {
        let (n, x) = (self.next(), self.exp());
        let d = self.v.action_digest(a, &n, &x);
        GuardianSig {
            public_key: k.public_key(&self.env),
            signature: BytesN::from_array(&self.env, &k.sign_digest(&d.to_array())),
            nonce: n,
            expiry_ledger: x,
        }
    }
    fn owner_ok(&self, a: &VaultAction) -> OwnerApproval {
        let (n, x) = (self.next(), self.exp());
        let d = self.v.action_digest(a, &n, &x);
        OwnerApproval {
            proof: OwnerProof::Passkey(self.owner.sign(&self.env, &d.to_array())),
            nonce: n,
            expiry_ledger: x,
        }
    }
    fn bal(&self, who: &Address) -> i128 {
        TokenClient::new(&self.env, &self.usdc).balance(who)
    }
    fn advance(&self, secs: u64) {
        let l = self.env.ledger().get();
        self.env.ledger().set_timestamp(l.timestamp + secs);
    }
}

#[test]
fn withdraw_needs_recovery_key_and_owner() {
    let s = S::new(false);
    let to = Address::generate(&s.env);
    let a = VaultAction::Withdraw(s.usdc.clone(), to.clone(), 500 * USD);
    s.v.withdraw(
        &s.usdc,
        &to,
        &(500 * USD),
        &s.mldsa(&s.recovery, &a),
        &SecondKey::Owner(s.owner_ok(&a)),
    );
    assert_eq!(s.bal(&to), 500 * USD);
}

#[test]
fn phone_alone_cannot_withdraw() {
    // A thief with the unlocked phone has the passkey but not the recovery key.
    let s = S::new(false);
    let thief = Address::generate(&s.env);
    let a = VaultAction::Withdraw(s.usdc.clone(), thief.clone(), 500 * USD);
    // The thief tries to pass a guardian-style signature from a key they made up.
    let r = s.v.try_withdraw(
        &s.usdc,
        &thief,
        &(500 * USD),
        &s.mldsa(&s.stranger, &a),
        &SecondKey::Owner(s.owner_ok(&a)),
    );
    assert_eq!(r, Err(Ok(Error::UnknownGuardian)));
    assert_eq!(s.bal(&thief), 0);
}

#[test]
fn guardian_cannot_replace_the_owner_unless_enabled() {
    let s = S::new(false);
    let to = Address::generate(&s.env);
    let a = VaultAction::Withdraw(s.usdc.clone(), to.clone(), USD);
    let r = s.v.try_withdraw(
        &s.usdc,
        &to,
        &USD,
        &s.mldsa(&s.recovery, &a),
        &SecondKey::Guardian(s.mldsa(&s.guardian, &a)),
    );
    assert_eq!(r, Err(Ok(Error::NotAllowed)));

    let s = S::new(true);
    let to = Address::generate(&s.env);
    let a = VaultAction::Withdraw(s.usdc.clone(), to.clone(), USD);
    s.v.withdraw(
        &s.usdc,
        &to,
        &USD,
        &s.mldsa(&s.recovery, &a),
        &SecondKey::Guardian(s.mldsa(&s.guardian, &a)),
    );
    assert_eq!(s.bal(&to), USD);
}

#[test]
fn signatures_cover_destination_and_amount() {
    let s = S::new(false);
    let to = Address::generate(&s.env);
    let other = Address::generate(&s.env);
    let signed = VaultAction::Withdraw(s.usdc.clone(), to.clone(), USD);
    let r = s.v.try_withdraw(
        &s.usdc,
        &other,
        &USD,
        &s.mldsa(&s.recovery, &signed),
        &SecondKey::Owner(s.owner_ok(&signed)),
    );
    assert!(
        r.is_err(),
        "a signature for one destination can't pay another"
    );
    let r = s.v.try_withdraw(
        &s.usdc,
        &to,
        &(2 * USD),
        &s.mldsa(&s.recovery, &signed),
        &SecondKey::Owner(s.owner_ok(&signed)),
    );
    assert!(r.is_err(), "nor a different amount");
}

#[test]
fn replayed_recovery_signature_is_refused() {
    let s = S::new(false);
    let to = Address::generate(&s.env);
    let a = VaultAction::Withdraw(s.usdc.clone(), to.clone(), USD);
    let rec = s.mldsa(&s.recovery, &a);
    s.v.withdraw(&s.usdc, &to, &USD, &rec, &SecondKey::Owner(s.owner_ok(&a)));
    assert_eq!(
        s.v.try_withdraw(&s.usdc, &to, &USD, &rec, &SecondKey::Owner(s.owner_ok(&a))),
        Err(Ok(Error::StaleNonce))
    );
}

#[test]
fn heir_change_needs_both_keys() {
    let s = S::new(false);
    let new_heir = Address::generate(&s.env);
    let a = VaultAction::SetHeir(Some(new_heir.clone()));
    s.v.set_heir(
        &Some(new_heir.clone()),
        &s.mldsa(&s.recovery, &a),
        &s.owner_ok(&a),
    );
    assert_eq!(s.v.config().heir, Some(new_heir));
}

#[test]
fn inherit_now_after_180_days_pays_only_the_heir() {
    let s = S::new(false);
    let assets = vec![&s.env, s.usdc.clone()];
    let a = VaultAction::InheritNow(assets.clone());
    assert_eq!(
        s.v.try_inherit_now(
            &assets,
            &s.mldsa(&s.recovery, &a),
            &s.mldsa(&s.guardian, &a)
        ),
        Err(Ok(Error::OwnerStillActive))
    );
    s.advance(180 * DAY);
    s.v.inherit_now(
        &assets,
        &s.mldsa(&s.recovery, &a),
        &s.mldsa(&s.guardian, &a),
    );
    assert_eq!(s.bal(&s.heir), 10_000 * USD);
}

#[test]
fn guardian_alone_claim_waits_30_days_and_owner_can_veto() {
    let s = S::new(false);
    let assets = vec![&s.env, s.usdc.clone()];
    s.advance(181 * DAY);
    s.v.start_inheritance(&s.mldsa(&s.guardian, &VaultAction::StartInheritance));
    s.advance(29 * DAY);
    assert_eq!(
        s.v.try_execute_inheritance(&assets),
        Err(Ok(Error::TooEarly))
    );
    s.v.veto_inheritance(&s.owner_ok(&VaultAction::VetoInheritance));
    s.advance(2 * DAY);
    assert_eq!(
        s.v.try_execute_inheritance(&assets),
        Err(Ok(Error::NoClaim))
    );
    assert_eq!(s.bal(&s.heir), 0);
}

#[test]
fn guardian_alone_claim_pays_heir_after_30_days() {
    let s = S::new(false);
    let assets = vec![&s.env, s.usdc.clone()];
    s.advance(181 * DAY);
    s.v.start_inheritance(&s.mldsa(&s.guardian, &VaultAction::StartInheritance));
    s.advance(30 * DAY);
    s.v.execute_inheritance(&assets);
    assert_eq!(s.bal(&s.heir), 10_000 * USD);
}

#[test]
fn owner_heartbeat_voids_a_claim() {
    let s = S::new(false);
    s.advance(181 * DAY);
    s.v.start_inheritance(&s.mldsa(&s.guardian, &VaultAction::StartInheritance));
    s.advance(DAY);
    s.v.heartbeat(&s.owner_ok(&VaultAction::Heartbeat));
    s.advance(30 * DAY);
    assert_eq!(
        s.v.try_execute_inheritance(&vec![&s.env, s.usdc.clone()]),
        Err(Ok(Error::OwnerStillActive))
    );
}

#[test]
fn stranger_cannot_start_inheritance() {
    let s = S::new(false);
    s.advance(181 * DAY);
    assert_eq!(
        s.v.try_start_inheritance(&s.mldsa(&s.stranger, &VaultAction::StartInheritance)),
        Err(Ok(Error::UnknownGuardian))
    );
}
