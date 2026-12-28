extern crate std;

use lifeboat_account::{LifeboatAccount, LifeboatAccountClient};
use lifeboat_common::{
    policy::{DAY, DEFAULT_LIMITS},
    types::*,
};
use soroban_sdk::{
    contract, contractimpl,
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
    /// A real Lifeboat account whose rescue vault is `vault`.
    fn account(&self, vault: &Address) -> LifeboatAccountClient<'static> {
        let id = self
            .env
            .register(LifeboatAccount, (acct_config(&self.env, vault),));
        LifeboatAccountClient::new(&self.env, &id)
    }
    fn link(&self, account: &Address) {
        let a = Some(account.clone());
        self.v
            .link_account(&a, &self.owner_ok(&VaultAction::LinkAccount(a.clone())));
    }
    fn start(&self) -> Result<(), Error> {
        match self
            .v
            .try_start_inheritance(&self.mldsa(&self.guardian, &VaultAction::StartInheritance))
        {
            Ok(_) => Ok(()),
            Err(Ok(e)) => Err(e),
            Err(Err(_)) => panic!("unexpected host error"),
        }
    }
}

fn acct_config(env: &Env, vault: &Address) -> Config {
    Config {
        owners: vec![
            env,
            OwnerKey::Passkey(Passkey::from_seed([9; 32]).public_key(env)),
        ],
        guardians: vec![env, Guardian::from_seed([1; 32]).key_hash(env)],
        freeze_key: None,
        vault: vault.clone(),
        heir: None,
        price_guard: Address::generate(env),
        limits: Limits::from_p(&DEFAULT_LIMITS),
    }
}

/// Names the vault in its config but traps when asked for its status, like
/// an archived or broken account.
#[contract]
struct BrokenAccount;

#[contractimpl]
impl BrokenAccount {
    pub fn __constructor(e: Env, config: Config) {
        e.storage().instance().set(&0u32, &config);
    }
    pub fn config(e: Env) -> Config {
        e.storage().instance().get(&0u32).unwrap()
    }
    pub fn status(_e: Env) -> Status {
        panic!("archived")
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
    let acct = s.account(&s.v.address);
    s.link(&acct.address);
    let a = VaultAction::Withdraw(s.usdc.clone(), acct.address.clone(), USD);
    s.v.withdraw(
        &s.usdc,
        &acct.address,
        &USD,
        &s.mldsa(&s.recovery, &a),
        &SecondKey::Guardian(s.mldsa(&s.guardian, &a)),
    );
    assert_eq!(s.bal(&acct.address), USD);
}

#[test]
fn kit_and_guardian_pay_only_the_linked_lifeboat() {
    // Even holding the Recovery Kit, a guardian can't choose a destination:
    // the guardian path pays only the account the owner linked.
    let s = S::new(true);
    let try_pay = |to: &Address| {
        let a = VaultAction::Withdraw(s.usdc.clone(), to.clone(), USD);
        s.v.try_withdraw(
            &s.usdc,
            to,
            &USD,
            &s.mldsa(&s.recovery, &a),
            &SecondKey::Guardian(s.mldsa(&s.guardian, &a)),
        )
    };
    let stranger = Address::generate(&s.env);
    // Not linked yet: the guardian path pays no one.
    assert_eq!(try_pay(&stranger), Err(Ok(Error::NotAllowed)));
    let acct = s.account(&s.v.address);
    s.link(&acct.address);
    // Linked: still not a stranger, nor the guardian's own choice...
    assert_eq!(try_pay(&stranger), Err(Ok(Error::NotAllowed)));
    assert_eq!(s.bal(&stranger), 0);
    // ...only the owner's own Lifeboat.
    assert_eq!(try_pay(&acct.address), Ok(Ok(())));
    assert_eq!(s.bal(&acct.address), USD);
    // The owner's two keys (kit + passkey) can still pay anywhere.
    let a = VaultAction::Withdraw(s.usdc.clone(), stranger.clone(), USD);
    s.v.withdraw(
        &s.usdc,
        &stranger,
        &USD,
        &s.mldsa(&s.recovery, &a),
        &SecondKey::Owner(s.owner_ok(&a)),
    );
    assert_eq!(s.bal(&stranger), USD);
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

// ---- one clock with the account ---------------------------------------------------------

#[test]
fn everyday_account_use_keeps_the_vault_switch_off() {
    // The owner never opens the vault, but uses their Lifeboat account.
    let s = S::new(false);
    let acct = s.account(&s.v.address);
    s.link(&acct.address);
    s.advance(100 * DAY);
    acct.mock_all_auths().heartbeat(); // any owner-signed account action
    s.advance(81 * DAY); // 181 days since the vault's own clock
    assert_eq!(s.start(), Err(Error::OwnerStillActive));
    assert_eq!(s.v.last_activity(), s.v.own_activity() + 100 * DAY);
    // 180 days after the account's last activity, the switch is armed.
    s.advance(99 * DAY);
    assert_eq!(s.start(), Ok(()));
}

#[test]
fn account_activity_voids_a_vault_claim_and_a_new_claim_can_start_later() {
    let s = S::new(false);
    let acct = s.account(&s.v.address);
    s.link(&acct.address);
    let assets = vec![&s.env, s.usdc.clone()];
    s.advance(181 * DAY);
    assert_eq!(s.start(), Ok(()));
    s.advance(DAY);
    acct.mock_all_auths().heartbeat();
    s.advance(30 * DAY);
    assert_eq!(
        s.v.try_execute_inheritance(&assets),
        Err(Ok(Error::OwnerStillActive))
    );
    // The void claim must not lock the heir out for good.
    s.advance(150 * DAY);
    assert_eq!(s.start(), Ok(()));
    s.advance(30 * DAY);
    s.v.execute_inheritance(&assets);
    assert_eq!(s.bal(&s.heir), 10_000 * USD);
}

#[test]
fn a_live_vault_claim_blocks_a_second_one() {
    let s = S::new(false);
    s.advance(181 * DAY);
    assert_eq!(s.start(), Ok(()));
    assert_eq!(s.start(), Err(Error::ClaimExists));
}

#[test]
fn heartbeat_voided_claim_is_replaced_after_180_more_days() {
    let s = S::new(false);
    s.advance(181 * DAY);
    assert_eq!(s.start(), Ok(()));
    s.advance(DAY);
    s.v.heartbeat(&s.owner_ok(&VaultAction::Heartbeat));
    s.advance(180 * DAY);
    assert_eq!(s.start(), Ok(()));
    s.advance(30 * DAY);
    s.v.execute_inheritance(&vec![&s.env, s.usdc.clone()]);
    assert_eq!(s.bal(&s.heir), 10_000 * USD);
}

#[test]
fn after_inheritance_pays_out_a_later_deposit_can_only_follow_to_the_heir() {
    // The claim stays stored after it pays. A later deposit can be swept
    // again without a new wait, but only to the same committed heir, and the
    // owner coming back voids it.
    let s = S::new(false);
    let assets = vec![&s.env, s.usdc.clone()];
    s.advance(181 * DAY);
    assert_eq!(s.start(), Ok(()));
    s.advance(30 * DAY);
    s.v.execute_inheritance(&assets);
    assert_eq!(s.bal(&s.heir), 10_000 * USD);
    StellarAssetClient::new(&s.env, &s.usdc)
        .mock_all_auths()
        .mint(&s.v.address, &(500 * USD));
    s.v.execute_inheritance(&assets);
    assert_eq!(s.bal(&s.heir), 10_500 * USD);
    assert_eq!(s.bal(&s.v.address), 0);
    // The owner turns out to be alive: the old claim can't pay again.
    StellarAssetClient::new(&s.env, &s.usdc)
        .mock_all_auths()
        .mint(&s.v.address, &(500 * USD));
    s.advance(DAY);
    s.v.heartbeat(&s.owner_ok(&VaultAction::Heartbeat));
    assert_eq!(
        s.v.try_execute_inheritance(&assets),
        Err(Ok(Error::OwnerStillActive))
    );
    assert_eq!(s.bal(&s.v.address), 500 * USD);
}

#[test]
fn linking_never_brings_the_switch_forward() {
    // The account has been idle far longer than the vault: linking it must
    // not make the owner look inactive sooner.
    let s = S::new(false);
    let acct = s.account(&s.v.address);
    s.advance(170 * DAY);
    s.link(&acct.address); // owner-signed, so the vault's own clock is now
    s.advance(20 * DAY); // 190 days since the account's last activity
    assert_eq!(s.start(), Err(Error::OwnerStillActive));
    assert_eq!(s.v.last_activity(), s.v.own_activity());
}

#[test]
fn only_an_account_that_names_this_vault_can_be_linked() {
    let s = S::new(false);
    let other = s.account(&Address::generate(&s.env));
    let a = Some(other.address.clone());
    assert_eq!(
        s.v.try_link_account(&a, &s.owner_ok(&VaultAction::LinkAccount(a.clone()))),
        Err(Ok(Error::NotThisVault))
    );
    // Not a Lifeboat at all (a token contract).
    let a = Some(s.usdc.clone());
    assert_eq!(
        s.v.try_link_account(&a, &s.owner_ok(&VaultAction::LinkAccount(a.clone()))),
        Err(Ok(Error::NotThisVault))
    );
    assert_eq!(s.v.account(), None);
}

#[test]
fn linking_needs_the_owner() {
    let s = S::new(false);
    let acct = s.account(&s.v.address);
    let a = Some(acct.address.clone());
    // An approval for a different action (unlinking) can't be reused to link.
    let wrong = s.owner_ok(&VaultAction::LinkAccount(None));
    assert!(s.v.try_link_account(&a, &wrong).is_err());
    // A guardian's key isn't the owner's.
    let stranger = Passkey::from_seed([77; 32]);
    let (n, x) = (s.next(), s.exp());
    let d =
        s.v.action_digest(&VaultAction::LinkAccount(a.clone()), &n, &x);
    let forged = OwnerApproval {
        proof: OwnerProof::Passkey(stranger.sign(&s.env, &d.to_array())),
        nonce: n,
        expiry_ledger: x,
    };
    assert!(s.v.try_link_account(&a, &forged).is_err());
    assert_eq!(s.v.account(), None);
    s.link(&acct.address);
    assert_eq!(s.v.account(), Some(acct.address.clone()));
    s.v.link_account(&None, &s.owner_ok(&VaultAction::LinkAccount(None)));
    assert_eq!(s.v.account(), None);
}

#[test]
fn a_broken_linked_account_falls_back_to_the_vaults_own_clock() {
    // An archived or broken account must never lock the heir out.
    let s = S::new(false);
    let broken = s
        .env
        .register(BrokenAccount, (acct_config(&s.env, &s.v.address),));
    s.link(&broken);
    s.advance(181 * DAY);
    assert_eq!(s.v.last_activity(), s.v.own_activity());
    assert_eq!(s.start(), Ok(()));
}
