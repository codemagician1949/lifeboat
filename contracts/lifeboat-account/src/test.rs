//! Unit tests for the Lifeboat account. Each test names the rule it proves;
//! docs/THREAT-MODEL.md points at these names.
extern crate std;

use price_guard::{AssetConfig, PriceGuard, Settings, Source};
use soroban_sdk::{
    auth::{Context, ContractContext, CreateContractHostFnContext},
    testutils::{Address as _, Ledger, MuxedAddress as _},
    token::{StellarAssetClient, TokenClient},
    vec,
    xdr::ToXdr,
    Address, BytesN, Env, IntoVal, MuxedAddress, Symbol, Val, Vec,
};
use test_utils::{Ed25519Key, Guardian, Passkey};

use crate::policy::{DAY, USD};
use crate::types::*;
use crate::{LifeboatAccount, LifeboatAccountClient};

const T0: u64 = 1_800_000_000;

pub struct Setup {
    pub env: Env,
    pub acct: LifeboatAccountClient<'static>,
    pub id: Address,
    pub usdc: Address,
    pub junk: Address,
    pub vault: Address,
    pub heir: Address,
    pub owner: Passkey,
    pub device2: Ed25519Key,
    pub freeze_key: Ed25519Key,
    pub g: [Guardian; 3],
    #[allow(dead_code)]
    pub guard: Address,
    nonce: std::cell::Cell<u64>,
}

pub fn default_limits() -> Limits {
    Limits::from_p(&crate::policy::DEFAULT_LIMITS)
}

impl Setup {
    /// `guardians`: how many of the 3 test guardians the account trusts.
    pub fn new(guardians: usize) -> Setup {
        let env = Env::default();
        env.cost_estimate().budget().reset_unlimited();
        env.ledger().set_timestamp(T0);
        env.ledger().set_sequence_number(1_000);
        let admin = Address::generate(&env);
        let usdc = env
            .register_stellar_asset_contract_v2(admin.clone())
            .address();
        let junk = env.register_stellar_asset_contract_v2(admin).address();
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
                        usdc.clone(),
                        AssetConfig {
                            decimals: 7,
                            sources: vec![&env, Source::Fixed(USD)],
                            min_sources: 1,
                        },
                    ),
                ],
            ),
        );
        let owner = Passkey::from_seed([9; 32]);
        let device2 = Ed25519Key::from_seed([8; 32]);
        let freeze_key = Ed25519Key::from_seed([7; 32]);
        let g = [
            Guardian::from_seed([1; 32]),
            Guardian::from_seed([2; 32]),
            Guardian::from_seed([3; 32]),
        ];
        let mut gh = Vec::new(&env);
        for x in g.iter().take(guardians) {
            gh.push_back(x.key_hash(&env));
        }
        let vault = Address::generate(&env);
        let heir = Address::generate(&env);
        let config = Config {
            owners: vec![
                &env,
                OwnerKey::Passkey(owner.public_key(&env)),
                OwnerKey::Ed25519(device2.public_key(&env)),
            ],
            guardians: gh,
            freeze_key: Some(freeze_key.public_key(&env)),
            vault: vault.clone(),
            heir: Some(heir.clone()),
            price_guard: guard.clone(),
            limits: default_limits(),
        };
        let id = env.register(LifeboatAccount, (config,));
        let acct = LifeboatAccountClient::new(&env, &id);
        StellarAssetClient::new(&env, &usdc)
            .mock_all_auths()
            .mint(&id, &(50_000 * USD));
        StellarAssetClient::new(&env, &junk)
            .mock_all_auths()
            .mint(&id, &(1_000_000 * USD));
        Setup {
            env,
            acct,
            id,
            usdc,
            junk,
            vault,
            heir,
            owner,
            device2,
            freeze_key,
            g,
            guard,
            nonce: std::cell::Cell::new(0),
        }
    }

    pub fn bal(&self, token: &Address, who: &Address) -> i128 {
        TokenClient::new(&self.env, token).balance(who)
    }

    pub fn advance(&self, secs: u64) {
        let l = self.env.ledger().get();
        self.env.ledger().set_timestamp(l.timestamp + secs);
        self.env
            .ledger()
            .set_sequence_number(l.sequence_number + (secs / 5) as u32);
    }

    /// A fresh, valid signature by guardian `i` over `action`.
    pub fn gsig(&self, i: usize, action: GuardianAction) -> GuardianSig {
        let n = self.nonce.get() + 1;
        self.nonce.set(n);
        self.gsig_with(i, action, n, self.env.ledger().sequence() + 100)
    }

    pub fn gsig_with(
        &self,
        i: usize,
        action: GuardianAction,
        nonce: u64,
        expiry: u32,
    ) -> GuardianSig {
        let digest = self.acct.action_digest(&action, &nonce, &expiry);
        let sig = self.g[i].sign_digest(&digest.to_array());
        GuardianSig {
            public_key: self.g[i].public_key(&self.env),
            signature: BytesN::from_array(&self.env, &sig),
            nonce,
            expiry_ledger: expiry,
        }
    }

    pub fn owner_sig(&self, payload: &BytesN<32>) -> OwnerSignature {
        let digest = owner_digest(&self.env, &self.id, payload);
        OwnerSignature {
            key: 0,
            proof: OwnerProof::Passkey(self.owner.sign(&self.env, &digest)),
        }
    }

    /// Runs `__check_auth` with a real owner passkey signature.
    pub fn check(&self, contexts: Vec<Context>) -> Result<(), Error> {
        let payload = BytesN::from_array(&self.env, &[42; 32]);
        let sig: Val = self.owner_sig(&payload).into_val(&self.env);
        match self
            .env
            .try_invoke_contract_check_auth::<Error>(&self.id, &payload, sig, &contexts)
        {
            Ok(()) => Ok(()),
            Err(Ok(e)) => Err(e),
            Err(Err(_)) => Err(Error::InvalidConfig), // trapped (e.g. bad signature)
        }
    }

    pub fn transfer_ctx(&self, token: &Address, to: &Address, amount: i128) -> Context {
        ctx(
            &self.env,
            token,
            "transfer",
            vec![
                &self.env,
                self.id.into_val(&self.env),
                to.into_val(&self.env),
                amount.into_val(&self.env),
            ],
        )
    }
}

pub fn owner_digest(env: &Env, account: &Address, payload: &BytesN<32>) -> [u8; 32] {
    let pre = OwnerAuthPreimage {
        account: account.clone(),
        signature_payload: payload.clone(),
    };
    env.crypto().sha256(&pre.to_xdr(env)).to_array()
}

pub fn ctx(env: &Env, contract: &Address, f: &str, args: Vec<Val>) -> Context {
    Context::Contract(ContractContext {
        contract: contract.clone(),
        fn_name: Symbol::new(env, f),
        args,
    })
}

// =========================================================================
// __check_auth: instant path and default deny
// =========================================================================

#[test]
fn instant_transfer_within_cap_is_allowed() {
    let s = Setup::new(1);
    let bob = Address::generate(&s.env);
    assert_eq!(
        s.check(vec![&s.env, s.transfer_ctx(&s.usdc, &bob, 60 * USD)]),
        Ok(())
    );
    assert_eq!(s.acct.spent_24h(), (60 * USD, 0));
}

#[test]
fn instant_transfer_over_cap_is_refused() {
    let s = Setup::new(1);
    let bob = Address::generate(&s.env);
    assert_eq!(
        s.check(vec![&s.env, s.transfer_ctx(&s.usdc, &bob, 101 * USD)]),
        Err(Error::OverInstantCap)
    );
}

#[test]
fn many_small_payments_hit_the_rolling_cap() {
    let s = Setup::new(1);
    let bob = Address::generate(&s.env);
    for _ in 0..10 {
        assert_eq!(
            s.check(vec![&s.env, s.transfer_ctx(&s.usdc, &bob, 10 * USD)]),
            Ok(())
        );
        s.advance(10 * 60);
    }
    assert_eq!(
        s.check(vec![&s.env, s.transfer_ctx(&s.usdc, &bob, USD)]),
        Err(Error::OverInstantCap)
    );
    s.advance(DAY);
    assert_eq!(
        s.check(vec![&s.env, s.transfer_ctx(&s.usdc, &bob, 50 * USD)]),
        Ok(()),
        "window rolled"
    );
}

#[test]
fn several_transfers_in_one_tx_share_the_cap() {
    let s = Setup::new(1);
    let bob = Address::generate(&s.env);
    let c = s.transfer_ctx(&s.usdc, &bob, 60 * USD);
    assert_eq!(
        s.check(vec![&s.env, c.clone(), c]),
        Err(Error::OverInstantCap)
    );
}

#[test]
fn unpriced_token_is_refused_instantly() {
    let s = Setup::new(1);
    let bob = Address::generate(&s.env);
    assert_eq!(
        s.check(vec![&s.env, s.transfer_ctx(&s.junk, &bob, 1)]),
        Err(Error::Unpriced)
    );
}

#[test]
fn frozen_account_refuses_instant_transfers() {
    let s = Setup::new(1);
    s.env.mock_all_auths();
    s.acct.freeze(&FreezeAuth::Owner);
    let bob = Address::generate(&s.env);
    assert_eq!(
        s.check(vec![&s.env, s.transfer_ctx(&s.usdc, &bob, USD)]),
        Err(Error::Frozen)
    );
}

#[test]
fn transfer_from_someone_else_is_refused() {
    let s = Setup::new(1);
    let other = Address::generate(&s.env);
    let c = ctx(
        &s.env,
        &s.usdc,
        "transfer",
        vec![
            &s.env,
            other.into_val(&s.env),
            other.into_val(&s.env),
            USD.into_val(&s.env),
        ],
    );
    assert_eq!(s.check(vec![&s.env, c]), Err(Error::TransferNotFromAccount));
}

#[test]
fn malformed_transfer_args_are_refused() {
    let s = Setup::new(1);
    let c = ctx(
        &s.env,
        &s.usdc,
        "transfer",
        vec![&s.env, s.id.into_val(&s.env)],
    );
    assert_eq!(s.check(vec![&s.env, c]), Err(Error::BadTransferArgs));
    let c = ctx(
        &s.env,
        &s.usdc,
        "transfer",
        vec![
            &s.env,
            s.id.into_val(&s.env),
            s.id.into_val(&s.env),
            5u32.into_val(&s.env),
        ],
    );
    assert_eq!(s.check(vec![&s.env, c]), Err(Error::BadTransferArgs));
}

#[test]
fn approve_counts_full_allowance_and_unlimited_is_refused() {
    let s = Setup::new(1);
    let spender = Address::generate(&s.env);
    let ap = |amt: i128| {
        ctx(
            &s.env,
            &s.usdc,
            "approve",
            vec![
                &s.env,
                s.id.into_val(&s.env),
                spender.into_val(&s.env),
                amt.into_val(&s.env),
                5_000u32.into_val(&s.env),
            ],
        )
    };
    assert_eq!(s.check(vec![&s.env, ap(i128::MAX)]), Err(Error::Unpriced));
    assert_eq!(
        s.check(vec![&s.env, ap(1_000_000 * USD)]),
        Err(Error::OverInstantCap)
    );
    assert_eq!(s.check(vec![&s.env, ap(80 * USD)]), Ok(()));
    assert_eq!(
        s.acct.spent_24h().0,
        80 * USD,
        "the whole allowance counts as spent"
    );
    s.env.mock_all_auths();
    s.acct.freeze(&FreezeAuth::Owner);
    assert_eq!(
        s.check(vec![&s.env, ap(0)]),
        Ok(()),
        "revoking is always allowed"
    );
    assert_eq!(s.check(vec![&s.env, ap(USD)]), Err(Error::Frozen));
}

#[test]
fn unknown_contract_call_is_denied_by_default() {
    let s = Setup::new(1);
    let dex = Address::generate(&s.env);
    assert_eq!(
        s.check(vec![&s.env, ctx(&s.env, &dex, "swap", vec![&s.env])]),
        Err(Error::NotAllowed)
    );
    assert_eq!(
        s.check(vec![&s.env, ctx(&s.env, &s.usdc, "burn", vec![&s.env])]),
        Err(Error::NotAllowed)
    );
}

#[test]
fn sep45_anchor_sign_in_is_allowed_but_cannot_carry_a_transfer() {
    let s = Setup::new(1);
    let anchor_auth = Address::generate(&s.env);
    let sign_in = ctx(&s.env, &anchor_auth, "web_auth_verify", vec![&s.env]);
    assert_eq!(s.check(vec![&s.env, sign_in.clone()]), Ok(()));
    // Any token movement bundled with it is still checked on its own.
    let thief = Address::generate(&s.env);
    assert_eq!(
        s.check(vec![
            &s.env,
            sign_in,
            ctx(
                &s.env,
                &s.usdc,
                "transfer",
                vec![
                    &s.env,
                    s.acct.address.into_val(&s.env),
                    thief.into_val(&s.env),
                    (1_000 * USD).into_val(&s.env)
                ]
            )
        ]),
        Err(Error::OverInstantCap)
    );
}

#[test]
fn allowlisted_call_needs_the_48h_path() {
    let s = Setup::new(1);
    s.env.mock_all_auths();
    let dex = Address::generate(&s.env);
    let swap = Symbol::new(&s.env, "swap");
    let id = s
        .acct
        .propose(&AdminChange::SetAllowed(dex.clone(), swap.clone(), true));
    s.advance(2 * DAY - 1);
    assert_eq!(s.acct.try_apply(&id, &None), Err(Ok(Error::TooEarly)));
    s.advance(1);
    s.acct.apply(&id, &None);
    assert_eq!(
        s.check(vec![&s.env, ctx(&s.env, &dex, "swap", vec![&s.env])]),
        Ok(())
    );
    s.acct.disallow(&dex, &swap);
    assert_eq!(
        s.check(vec![&s.env, ctx(&s.env, &dex, "swap", vec![&s.env])]),
        Err(Error::NotAllowed),
        "removal is instant"
    );
}

#[test]
fn contract_creation_is_denied() {
    let s = Setup::new(1);
    let c = Context::CreateContractHostFn(CreateContractHostFnContext {
        executable: soroban_sdk::auth::ContractExecutable::Wasm(BytesN::from_array(
            &s.env, &[0; 32],
        )),
        salt: BytesN::from_array(&s.env, &[0; 32]),
    });
    assert_eq!(s.check(vec![&s.env, c]), Err(Error::ContractCreationDenied));
}

#[test]
fn own_functions_need_only_owner_auth() {
    let s = Setup::new(1);
    assert_eq!(
        s.check(vec![&s.env, ctx(&s.env, &s.id, "queue", vec![&s.env])]),
        Ok(())
    );
}

#[test]
fn bad_owner_signature_traps() {
    let s = Setup::new(1);
    let payload = BytesN::from_array(&s.env, &[42; 32]);
    let other = BytesN::from_array(&s.env, &[43; 32]);
    let sig: Val = s.owner_sig(&other).into_val(&s.env);
    let r = s
        .env
        .try_invoke_contract_check_auth::<Error>(&s.id, &payload, sig, &vec![&s.env]);
    assert!(r.is_err());
}

#[test]
fn owner_signature_is_bound_to_the_account() {
    // The same passkey owns a second account (like a decoy). A signature
    // made for account A must not authorize account B.
    let s = Setup::new(1);
    let mut cfg = s.acct.config();
    cfg.vault = Address::generate(&s.env);
    let b = s.env.register(LifeboatAccount, (cfg,));
    let payload = BytesN::from_array(&s.env, &[42; 32]);
    let sig: Val = s.owner_sig(&payload).into_val(&s.env); // made for s.id
    assert!(s
        .env
        .try_invoke_contract_check_auth::<Error>(&b, &payload, sig, &vec![&s.env])
        .is_err());
}

#[test]
fn ed25519_second_device_can_sign() {
    let s = Setup::new(1);
    let payload = BytesN::from_array(&s.env, &[42; 32]);
    let d = owner_digest(&s.env, &s.id, &payload);
    let sig = OwnerSignature {
        key: 1,
        proof: OwnerProof::Ed25519(s.device2.sign(&s.env, &d)),
    };
    assert!(s
        .env
        .try_invoke_contract_check_auth::<Error>(
            &s.id,
            &payload,
            sig.into_val(&s.env),
            &vec![&s.env]
        )
        .is_ok());
    let wrong = OwnerSignature {
        key: 0,
        proof: OwnerProof::Ed25519(s.device2.sign(&s.env, &d)),
    };
    assert_eq!(
        s.env.try_invoke_contract_check_auth::<Error>(
            &s.id,
            &payload,
            wrong.into_val(&s.env),
            &vec![&s.env]
        ),
        Err(Ok(Error::WrongProofType))
    );
    let unknown = OwnerSignature {
        key: 7,
        proof: OwnerProof::Ed25519(s.device2.sign(&s.env, &d)),
    };
    assert_eq!(
        s.env.try_invoke_contract_check_auth::<Error>(
            &s.id,
            &payload,
            unknown.into_val(&s.env),
            &vec![&s.env]
        ),
        Err(Ok(Error::UnknownOwnerKey))
    );
}

#[test]
fn owner_functions_require_auth() {
    let s = Setup::new(1);
    let bob = Address::generate(&s.env);
    assert!(s.acct.try_queue(&s.usdc, &bob, &(500 * USD)).is_err());
    assert!(s.acct.try_freeze(&FreezeAuth::Owner).is_err());
    assert!(s.acct.try_propose(&AdminChange::SetVault(bob)).is_err());
}

// =========================================================================
// Contacts
// =========================================================================

#[test]
fn contact_activates_after_24h_and_uses_contact_cap() {
    let s = Setup::new(1);
    s.env.mock_all_auths();
    let mum = Address::generate(&s.env);
    let id = s.acct.propose(&AdminChange::AddContact(mum.clone()));
    assert_eq!(
        s.check(vec![&s.env, s.transfer_ctx(&s.usdc, &mum, 300 * USD)]),
        Err(Error::OverInstantCap)
    );
    s.advance(DAY - 1);
    assert_eq!(s.acct.try_apply(&id, &None), Err(Ok(Error::TooEarly)));
    s.advance(1);
    s.acct.apply(&id, &None);
    assert!(s.acct.is_contact(&mum));
    assert_eq!(
        s.check(vec![&s.env, s.transfer_ctx(&s.usdc, &mum, 300 * USD)]),
        Ok(())
    );
    assert_eq!(s.acct.spent_24h(), (0, 300 * USD), "separate buckets");
    let bob = Address::generate(&s.env);
    assert_eq!(
        s.check(vec![&s.env, s.transfer_ctx(&s.usdc, &bob, 100 * USD)]),
        Ok(()),
        "instant bucket untouched"
    );
    s.acct.remove_contact(&mum);
    assert!(!s.acct.is_contact(&mum), "removal is instant");
}

// =========================================================================
// Queue, execute, cancel, veto
// =========================================================================

#[test]
fn queued_transfer_waits_its_tier_then_executes() {
    let s = Setup::new(1);
    s.env.mock_all_auths();
    let bob = Address::generate(&s.env);
    let id = s.acct.queue(&s.usdc, &bob, &(500 * USD));
    let t = s.acct.get_transfer(&id).unwrap();
    assert_eq!(t.executable_after, T0 + DAY);
    assert_eq!(t.usd, Some(500 * USD));
    assert_eq!(s.acct.try_execute(&id), Err(Ok(Error::TooEarly)));
    s.advance(DAY);
    s.acct.execute(&id);
    assert_eq!(s.bal(&s.usdc, &bob), 500 * USD);
    assert_eq!(s.acct.try_execute(&id), Err(Ok(Error::NotPending)));
    assert_eq!(s.acct.pending().len(), 0);
}

/// A token that records where `transfer` was told to pay, muxed id included.
/// (The test SAC would need a trustline for a generated G account.)
#[soroban_sdk::contract]
pub struct RecordingToken;

#[soroban_sdk::contractimpl]
impl RecordingToken {
    pub fn transfer(e: Env, _from: Address, to: MuxedAddress, amount: i128) {
        e.storage()
            .instance()
            .set(&Symbol::new(&e, "to"), &to.to_strkey());
        e.storage().instance().set(&Symbol::new(&e, "amt"), &amount);
    }
    pub fn paid_to(e: Env) -> Option<soroban_sdk::String> {
        e.storage().instance().get(&Symbol::new(&e, "to"))
    }
}

#[test]
fn queued_transfer_to_a_muxed_address_keeps_its_memo_id() {
    // Anchor cash-outs (SEP-24) pay a muxed address: the memo id tells the
    // anchor which withdrawal the money is for. A big cash-out queues, so the
    // id must survive the wait and reach the token transfer unchanged.
    let s = Setup::new(1);
    s.env.mock_all_auths();
    let tok = s.env.register(RecordingToken, ());
    let mx = MuxedAddress::generate(&s.env);
    let id = s.acct.queue(&tok, &mx, &(500 * USD));
    let t = s.acct.get_transfer(&id).unwrap();
    assert_eq!(t.to, mx.address(), "the policy sees the base account");
    assert_eq!(s.acct.muxed_to(&id), Some(mx.to_strkey()));
    s.advance(3 * DAY);
    s.acct.execute(&id);
    let paid = RecordingTokenClient::new(&s.env, &tok).paid_to();
    assert_eq!(paid, Some(mx.to_strkey()), "memo id reached the token");
    let plain = Address::generate(&s.env);
    let id2 = s.acct.queue(&s.usdc, &plain, &(500 * USD));
    assert_eq!(
        s.acct.muxed_to(&id2),
        None,
        "plain addresses store nothing extra"
    );
}

#[test]
fn tiers_48h_72h_and_unpriced() {
    let s = Setup::new(1);
    s.env.mock_all_auths();
    let bob = Address::generate(&s.env);
    let a = s.acct.queue(&s.usdc, &bob, &(5_000 * USD));
    let b = s.acct.queue(&s.usdc, &bob, &(20_000 * USD));
    let c = s.acct.queue(&s.junk, &bob, &1);
    assert_eq!(
        s.acct.get_transfer(&a).unwrap().executable_after,
        T0 + 2 * DAY
    );
    assert_eq!(
        s.acct.get_transfer(&b).unwrap().executable_after,
        T0 + 3 * DAY
    );
    let jt = s.acct.get_transfer(&c).unwrap();
    assert_eq!(jt.usd, None);
    assert_eq!(
        jt.executable_after,
        T0 + 3 * DAY,
        "junk token waits the longest"
    );
}

#[test]
fn queued_transfer_expires() {
    let s = Setup::new(1);
    s.env.mock_all_auths();
    let bob = Address::generate(&s.env);
    let id = s.acct.queue(&s.usdc, &bob, &(500 * USD));
    s.advance(DAY + crate::EXECUTION_WINDOW + 1);
    assert_eq!(s.acct.try_execute(&id), Err(Ok(Error::Expired)));
}

#[test]
fn owner_can_cancel() {
    let s = Setup::new(1);
    s.env.mock_all_auths();
    let bob = Address::generate(&s.env);
    let id = s.acct.queue(&s.usdc, &bob, &(500 * USD));
    s.acct.cancel(&id);
    s.advance(DAY);
    assert_eq!(s.acct.try_execute(&id), Err(Ok(Error::NotPending)));
    assert_eq!(
        s.acct.get_transfer(&id).unwrap().status,
        TransferStatus::Cancelled
    );
}

#[test]
fn guardian_veto_stops_a_queued_transfer() {
    let s = Setup::new(1);
    s.env.mock_all_auths();
    let robber = Address::generate(&s.env);
    let id = s.acct.queue(&s.usdc, &robber, &(5_000 * USD));
    s.acct.veto(&id, &s.gsig(0, GuardianAction::Veto(id)));
    s.advance(3 * DAY);
    assert_eq!(s.acct.try_execute(&id), Err(Ok(Error::NotPending)));
    assert_eq!(s.bal(&s.usdc, &robber), 0);
}

#[test]
fn veto_by_stranger_is_refused() {
    let s = Setup::new(1); // only guardian 0 is trusted
    s.env.mock_all_auths();
    let bob = Address::generate(&s.env);
    let id = s.acct.queue(&s.usdc, &bob, &(500 * USD));
    assert_eq!(
        s.acct.try_veto(&id, &s.gsig(1, GuardianAction::Veto(id))),
        Err(Ok(Error::UnknownGuardian))
    );
}

#[test]
fn guardian_signature_replay_is_refused() {
    let s = Setup::new(1);
    s.env.mock_all_auths();
    let bob = Address::generate(&s.env);
    let a = s.acct.queue(&s.usdc, &bob, &(500 * USD));
    let sig = s.gsig(0, GuardianAction::Veto(a));
    s.acct.veto(&a, &sig);
    let b = s.acct.queue(&s.usdc, &bob, &(500 * USD));
    // Same nonce again (even with a valid signature for the new action).
    let replay = s.gsig_with(
        0,
        GuardianAction::Veto(b),
        sig.nonce,
        s.env.ledger().sequence() + 10,
    );
    assert_eq!(s.acct.try_veto(&b, &replay), Err(Ok(Error::StaleNonce)));
    assert_eq!(s.acct.nonce(&s.g[0].key_hash(&s.env)), sig.nonce);
}

#[test]
fn expired_guardian_signature_is_refused() {
    let s = Setup::new(1);
    s.env.mock_all_auths();
    let bob = Address::generate(&s.env);
    let id = s.acct.queue(&s.usdc, &bob, &(500 * USD));
    let sig = s.gsig_with(
        0,
        GuardianAction::Veto(id),
        1,
        s.env.ledger().sequence() + 5,
    );
    s.advance(60);
    assert_eq!(s.acct.try_veto(&id, &sig), Err(Ok(Error::SignatureExpired)));
}

#[test]
fn signature_for_another_action_traps() {
    let s = Setup::new(1);
    s.env.mock_all_auths();
    let bob = Address::generate(&s.env);
    let a = s.acct.queue(&s.usdc, &bob, &(500 * USD));
    let b = s.acct.queue(&s.usdc, &bob, &(500 * USD));
    let sig_for_a = s.gsig(0, GuardianAction::Veto(a));
    assert!(
        s.acct.try_veto(&b, &sig_for_a).is_err(),
        "ML-DSA verification fails and traps"
    );
    assert_eq!(
        s.acct.get_transfer(&b).unwrap().status,
        TransferStatus::Pending
    );
}

#[test]
fn tampered_guardian_signature_traps() {
    let s = Setup::new(1);
    s.env.mock_all_auths();
    let bob = Address::generate(&s.env);
    let id = s.acct.queue(&s.usdc, &bob, &(500 * USD));
    let mut sig = s.gsig(0, GuardianAction::Veto(id));
    let mut raw = sig.signature.to_array();
    raw[100] ^= 1;
    sig.signature = BytesN::from_array(&s.env, &raw);
    assert!(s.acct.try_veto(&id, &sig).is_err());
}

#[test]
fn action_digest_matches_the_documented_layout() {
    let s = Setup::new(1);
    let action = GuardianAction::Veto(7);
    let mut msg = soroban_sdk::Bytes::from_slice(&s.env, b"LIFEBOAT-v1");
    msg.extend_from_array(&s.env.ledger().network_id().to_array());
    msg.append(&s.id.clone().to_xdr(&s.env));
    msg.append(&action.clone().to_xdr(&s.env));
    msg.extend_from_array(&5u64.to_be_bytes());
    msg.extend_from_array(&99u32.to_be_bytes());
    let expected: BytesN<32> = s.env.crypto().sha256(&msg).into();
    assert_eq!(s.acct.action_digest(&action, &5, &99), expected);
}

// =========================================================================
// Freeze, unfreeze, rescue
// =========================================================================

#[test]
fn freeze_blocks_every_exit_except_rescue() {
    let s = Setup::new(1);
    s.env.mock_all_auths();
    let bob = Address::generate(&s.env);
    let q = s.acct.queue(&s.usdc, &bob, &(500 * USD));
    // schedule
    let p = s.acct.propose(&AdminChange::AddSchedule(ScheduleSpec {
        asset: s.usdc.clone(),
        to: bob.clone(),
        amount: 10 * USD,
        interval: DAY,
    }));
    s.advance(2 * DAY);
    s.acct.apply(&p, &None);
    s.acct
        .freeze(&FreezeAuth::Guardian(s.gsig(0, GuardianAction::Freeze)));
    assert!(s.acct.status().frozen);
    assert_eq!(s.acct.try_execute(&q), Err(Ok(Error::Frozen)));
    assert_eq!(s.acct.try_pay_scheduled(&1), Err(Ok(Error::Frozen)));
    assert_eq!(
        s.acct.try_queue(&s.usdc, &bob, &USD),
        Err(Ok(Error::Frozen))
    );
    assert_eq!(
        s.check(vec![&s.env, s.transfer_ctx(&s.usdc, &bob, USD)]),
        Err(Error::Frozen)
    );
    assert_eq!(
        s.acct
            .try_guardian_approve(&q, &vec![&s.env, s.gsig(0, GuardianAction::Approve(q))]),
        Err(Ok(Error::Frozen))
    );
    // Rescue still works and only pays the vault.
    s.acct.rescue(
        &s.gsig(0, GuardianAction::Rescue(vec![&s.env, s.usdc.clone()])),
        &vec![&s.env, s.usdc.clone()],
    );
    assert_eq!(s.bal(&s.usdc, &s.vault), 50_000 * USD);
    assert_eq!(s.bal(&s.usdc, &bob), 0);
}

#[test]
fn freeze_only_key_can_freeze_and_nothing_else() {
    let s = Setup::new(1);
    let n = 1u64;
    let exp = s.env.ledger().sequence() + 10;
    let d = s.acct.action_digest(&GuardianAction::Freeze, &n, &exp);
    let sig = FreezeKeySig {
        signature: s.freeze_key.sign(&s.env, &d.to_array()),
        nonce: n,
        expiry_ledger: exp,
    };
    s.acct.freeze(&FreezeAuth::FreezeKey(sig.clone()));
    assert!(s.acct.status().frozen);
    assert_eq!(
        s.acct.try_freeze(&FreezeAuth::FreezeKey(sig)),
        Err(Ok(Error::StaleNonce)),
        "no replay"
    );
    // The freeze key is not an owner key and not a guardian.
    let payload = BytesN::from_array(&s.env, &[1; 32]);
    let dg = owner_digest(&s.env, &s.id, &payload);
    let fake = OwnerSignature {
        key: 1,
        proof: OwnerProof::Ed25519(s.freeze_key.sign(&s.env, &dg)),
    };
    assert!(s
        .env
        .try_invoke_contract_check_auth::<Error>(
            &s.id,
            &payload,
            fake.into_val(&s.env),
            &vec![&s.env]
        )
        .is_err());
}

#[test]
fn unfreeze_with_owner_and_guardian_is_instant() {
    let s = Setup::new(1);
    s.env.mock_all_auths();
    s.acct.freeze(&FreezeAuth::Owner);
    assert!(
        s.acct
            .try_unfreeze(&s.gsig(0, GuardianAction::Freeze))
            .is_err(),
        "wrong action"
    );
    s.acct.unfreeze(&s.gsig(0, GuardianAction::Unfreeze));
    assert!(!s.acct.status().frozen);
}

#[test]
fn owner_alone_unfreezes_after_72h_unless_vetoed() {
    let s = Setup::new(1);
    s.env.mock_all_auths();
    s.acct.freeze(&FreezeAuth::Owner);
    let p = s.acct.propose(&AdminChange::Unfreeze);
    s.advance(3 * DAY - 1);
    assert_eq!(s.acct.try_apply(&p, &None), Err(Ok(Error::TooEarly)));
    s.advance(1);
    s.acct.apply(&p, &None);
    assert!(!s.acct.status().frozen);

    s.acct.freeze(&FreezeAuth::Owner);
    let p2 = s.acct.propose(&AdminChange::Unfreeze);
    s.acct
        .veto_proposal(&p2, &s.gsig(0, GuardianAction::VetoAdmin(p2)));
    s.advance(3 * DAY);
    assert_eq!(
        s.acct.try_apply(&p2, &None),
        Err(Ok(Error::ProposalNotPending))
    );
    assert!(s.acct.status().frozen);
}

#[test]
fn rescue_goes_only_to_the_vault() {
    let s = Setup::new(1);
    let assets = vec![&s.env, s.usdc.clone(), s.junk.clone()];
    s.acct
        .rescue(&s.gsig(0, GuardianAction::Rescue(assets.clone())), &assets);
    assert_eq!(s.bal(&s.usdc, &s.vault), 50_000 * USD);
    assert_eq!(s.bal(&s.junk, &s.vault), 1_000_000 * USD);
    assert_eq!(s.bal(&s.usdc, &s.id), 0);
    assert!(s.acct.status().frozen, "rescue also freezes");
}

#[test]
fn rescue_signature_covers_the_asset_list() {
    let s = Setup::new(1);
    let one = vec![&s.env, s.usdc.clone()];
    let two = vec![&s.env, s.usdc.clone(), s.junk.clone()];
    assert!(s
        .acct
        .try_rescue(&s.gsig(0, GuardianAction::Rescue(one)), &two)
        .is_err());
}

#[test]
fn rescue_by_stranger_is_refused() {
    let s = Setup::new(1);
    let a = vec![&s.env, s.usdc.clone()];
    assert_eq!(
        s.acct
            .try_rescue(&s.gsig(2, GuardianAction::Rescue(a.clone())), &a),
        Err(Ok(Error::UnknownGuardian))
    );
}

// =========================================================================
// Early approval (A1)
// =========================================================================

#[test]
fn one_guardian_releases_a_small_transfer_early() {
    let s = Setup::new(1);
    s.env.mock_all_auths();
    let landlord = Address::generate(&s.env);
    let id = s.acct.queue(&s.usdc, &landlord, &(800 * USD));
    s.acct
        .guardian_approve(&id, &vec![&s.env, s.gsig(0, GuardianAction::Approve(id))]);
    assert_eq!(
        s.bal(&s.usdc, &landlord),
        800 * USD,
        "same destination, same amount"
    );
}

#[test]
fn big_transfer_needs_two_guardians_to_release_early() {
    let s = Setup::new(2);
    s.env.mock_all_auths();
    let hospital = Address::generate(&s.env);
    let id = s.acct.queue(&s.usdc, &hospital, &(3_000 * USD));
    assert_eq!(
        s.acct
            .try_guardian_approve(&id, &vec![&s.env, s.gsig(0, GuardianAction::Approve(id))]),
        Err(Ok(Error::NotEnoughGuardians))
    );
    let a = s.gsig(0, GuardianAction::Approve(id));
    assert_eq!(
        s.acct
            .try_guardian_approve(&id, &vec![&s.env, a.clone(), a]),
        Err(Ok(Error::StaleNonce)),
        "same guardian twice"
    );
    s.acct.guardian_approve(
        &id,
        &vec![
            &s.env,
            s.gsig(0, GuardianAction::Approve(id)),
            s.gsig(1, GuardianAction::Approve(id)),
        ],
    );
    assert_eq!(s.bal(&s.usdc, &hospital), 3_000 * USD);
}

#[test]
fn single_guardian_account_can_never_release_big_transfers_early() {
    let s = Setup::new(1);
    s.env.mock_all_auths();
    let x = Address::generate(&s.env);
    let id = s.acct.queue(&s.usdc, &x, &(3_000 * USD));
    assert_eq!(
        s.acct
            .try_guardian_approve(&id, &vec![&s.env, s.gsig(0, GuardianAction::Approve(id))]),
        Err(Ok(Error::NotEnoughGuardians))
    );
}

#[test]
fn early_approval_blocked_24h_after_freeze_or_unfreeze() {
    let s = Setup::new(1);
    s.env.mock_all_auths();
    let x = Address::generate(&s.env);
    let id = s.acct.queue(&s.usdc, &x, &(500 * USD));
    s.acct.freeze(&FreezeAuth::Owner);
    s.acct.unfreeze(&s.gsig(0, GuardianAction::Unfreeze)); // forced unfreeze
    assert_eq!(
        s.acct
            .try_guardian_approve(&id, &vec![&s.env, s.gsig(0, GuardianAction::Approve(id))]),
        Err(Ok(Error::EarlyApprovalBlocked))
    );
    s.advance(DAY);
    s.acct
        .guardian_approve(&id, &vec![&s.env, s.gsig(0, GuardianAction::Approve(id))]);
    assert_eq!(s.bal(&s.usdc, &x), 500 * USD);
}

// =========================================================================
// Admin queue: tighten instantly, loosen slowly
// =========================================================================

#[test]
fn tighten_is_instant_loosen_is_refused() {
    let s = Setup::new(1);
    s.env.mock_all_auths();
    let mut l = default_limits();
    l.instant_cap = 20 * USD;
    s.acct.tighten(&l);
    let bob = Address::generate(&s.env);
    assert_eq!(
        s.check(vec![&s.env, s.transfer_ctx(&s.usdc, &bob, 30 * USD)]),
        Err(Error::OverInstantCap)
    );
    let mut loose = l.clone();
    loose.instant_cap = 1_000 * USD;
    assert_eq!(s.acct.try_tighten(&loose), Err(Ok(Error::NotTightening)));
    let id = s.acct.propose(&AdminChange::SetLimits(loose.clone()));
    s.advance(2 * DAY);
    s.acct.apply(&id, &None);
    assert_eq!(s.acct.config().limits, loose);
}

#[test]
fn vault_swap_waits_48h_and_can_be_vetoed() {
    let s = Setup::new(1);
    s.env.mock_all_auths();
    let thief = Address::generate(&s.env);
    let id = s.acct.propose(&AdminChange::SetVault(thief));
    s.acct
        .veto_proposal(&id, &s.gsig(0, GuardianAction::VetoAdmin(id)));
    s.advance(3 * DAY);
    assert_eq!(
        s.acct.try_apply(&id, &None),
        Err(Ok(Error::ProposalNotPending))
    );
    assert_eq!(s.acct.config().vault, s.vault);
}

#[test]
fn new_freeze_key_waits_48h_then_replaces_the_old_one() {
    // A recovered phone re-arms duress by proposing its own freeze-only key.
    let s = Setup::new(1);
    s.env.mock_all_auths();
    let new_key = Ed25519Key::from_seed([42; 32]);
    let freeze_with = |k: &Ed25519Key, n: u64| {
        let exp = s.env.ledger().sequence() + 10;
        let d = s.acct.action_digest(&GuardianAction::Freeze, &n, &exp);
        FreezeAuth::FreezeKey(FreezeKeySig {
            signature: k.sign(&s.env, &d.to_array()),
            nonce: n,
            expiry_ledger: exp,
        })
    };
    let id = s
        .acct
        .propose(&AdminChange::SetFreezeKey(Some(new_key.public_key(&s.env))));
    assert_eq!(s.acct.try_apply(&id, &None), Err(Ok(Error::TooEarly)));
    // Not applied yet: the new key can't freeze (a bad signature traps).
    assert!(s.acct.try_freeze(&freeze_with(&new_key, 1)).is_err());
    assert!(!s.acct.status().frozen);
    s.advance(2 * DAY + 1);
    s.acct.apply(&id, &None);
    assert_eq!(s.acct.config().freeze_key, Some(new_key.public_key(&s.env)));
    // The old key (on the lost phone) no longer works; the new one does.
    assert!(s.acct.try_freeze(&freeze_with(&s.freeze_key, 1)).is_err());
    s.acct.freeze(&freeze_with(&new_key, 1));
    assert!(s.acct.status().frozen);
}

#[test]
fn freeze_key_change_can_be_vetoed() {
    let s = Setup::new(1);
    s.env.mock_all_auths();
    let rogue = Ed25519Key::from_seed([66; 32]);
    let id = s
        .acct
        .propose(&AdminChange::SetFreezeKey(Some(rogue.public_key(&s.env))));
    s.acct
        .veto_proposal(&id, &s.gsig(0, GuardianAction::VetoAdmin(id)));
    s.advance(3 * DAY);
    assert_eq!(
        s.acct.try_apply(&id, &None),
        Err(Ok(Error::ProposalNotPending))
    );
    assert_eq!(
        s.acct.config().freeze_key,
        Some(s.freeze_key.public_key(&s.env))
    );
}

#[test]
fn loosening_cannot_apply_while_frozen() {
    let s = Setup::new(1);
    s.env.mock_all_auths();
    let id = s
        .acct
        .propose(&AdminChange::SetVault(Address::generate(&s.env)));
    s.acct.freeze(&FreezeAuth::Owner);
    s.advance(2 * DAY);
    assert_eq!(s.acct.try_apply(&id, &None), Err(Ok(Error::Frozen)));
}

#[test]
fn guardian_removal_takes_7_days_and_the_target_cannot_veto() {
    let s = Setup::new(2);
    s.env.mock_all_auths();
    let rogue = s.g[1].key_hash(&s.env);
    let id = s.acct.propose(&AdminChange::RemoveGuardian(rogue.clone()));
    assert_eq!(
        s.acct
            .try_veto_proposal(&id, &s.gsig(1, GuardianAction::VetoAdmin(id))),
        Err(Ok(Error::GuardianCannotVetoOwnRemoval))
    );
    s.advance(7 * DAY - 1);
    assert_eq!(s.acct.try_apply(&id, &None), Err(Ok(Error::TooEarly)));
    s.advance(1);
    s.acct.apply(&id, &None);
    assert!(!s.acct.config().guardians.contains(&rogue));
}

#[test]
fn last_guardian_cannot_be_removed() {
    let s = Setup::new(1);
    s.env.mock_all_auths();
    assert_eq!(
        s.acct
            .try_propose(&AdminChange::RemoveGuardian(s.g[0].key_hash(&s.env))),
        Err(Ok(Error::LastGuardian))
    );
}

#[test]
fn add_guardian_waits_48h() {
    let s = Setup::new(1);
    s.env.mock_all_auths();
    let h = s.g[2].key_hash(&s.env);
    let id = s.acct.propose(&AdminChange::AddGuardian(h.clone()));
    assert_eq!(
        s.acct
            .try_propose(&AdminChange::AddGuardian(s.g[0].key_hash(&s.env))),
        Err(Ok(Error::DuplicateGuardian))
    );
    s.advance(2 * DAY);
    s.acct.apply(&id, &None);
    assert!(s.acct.config().guardians.contains(&h));
}

#[test]
fn upgrade_needs_a_guardian_signature() {
    let s = Setup::new(1);
    s.env.mock_all_auths();
    let id = s
        .acct
        .propose(&AdminChange::Upgrade(BytesN::from_array(&s.env, &[5; 32])));
    s.advance(2 * DAY);
    assert_eq!(
        s.acct.try_apply(&id, &None),
        Err(Ok(Error::UpgradeNeedsGuardian))
    );
    // A signature for a different proposal id doesn't work either.
    assert!(s
        .acct
        .try_apply(
            &id,
            &Some(s.gsig(0, GuardianAction::ApproveUpgrade(id + 1)))
        )
        .is_err());
}

#[test]
fn recovery_by_guardian_waits_7_days_owner_can_cancel() {
    let s = Setup::new(2);
    s.env.mock_all_auths();
    let new_key = Ed25519Key::from_seed([77; 32]);
    let owners = vec![&s.env, OwnerKey::Ed25519(new_key.public_key(&s.env))];
    assert_eq!(
        s.acct.try_propose(&AdminChange::Recovery(owners.clone())),
        Err(Ok(Error::WrongProposer))
    );
    let id = s.acct.propose_recovery(
        &owners,
        &s.gsig(0, GuardianAction::ProposeRecovery(owners.clone())),
    );
    assert_eq!(
        s.acct
            .try_veto_proposal(&id, &s.gsig(1, GuardianAction::VetoAdmin(id))),
        Err(Ok(Error::WrongProposer)),
        "only the owner stops a recovery"
    );
    s.acct.cancel_proposal(&id);
    let id2 = s.acct.propose_recovery(
        &owners,
        &s.gsig(0, GuardianAction::ProposeRecovery(owners.clone())),
    );
    s.advance(7 * DAY);
    s.acct.apply(&id2, &None);
    assert_eq!(s.acct.config().owners, owners);
}

// =========================================================================
// Scheduled payments (B4) and inheritance (C2)
// =========================================================================

#[test]
fn scheduled_payment_pays_only_the_committed_recipient() {
    let s = Setup::new(1);
    s.env.mock_all_auths();
    let school = Address::generate(&s.env);
    let id = s.acct.propose(&AdminChange::AddSchedule(ScheduleSpec {
        asset: s.usdc.clone(),
        to: school.clone(),
        amount: 200 * USD,
        interval: 30 * DAY,
    }));
    s.advance(2 * DAY);
    s.acct.apply(&id, &None);
    let sid = s.acct.schedules().get(0).unwrap().id;
    s.acct.pay_scheduled(&sid);
    assert_eq!(s.acct.try_pay_scheduled(&sid), Err(Ok(Error::NotDue)));
    s.advance(90 * DAY);
    s.acct.pay_scheduled(&sid);
    assert_eq!(
        s.acct.try_pay_scheduled(&sid),
        Err(Ok(Error::NotDue)),
        "no catch-up burst"
    );
    assert_eq!(s.bal(&s.usdc, &school), 400 * USD);
    s.acct.cancel_schedule(&sid);
    s.advance(60 * DAY);
    assert_eq!(
        s.acct.try_pay_scheduled(&sid),
        Err(Ok(Error::NoSuchSchedule))
    );
}

#[test]
fn inheritance_needs_180_days_then_30_more() {
    let s = Setup::new(1);
    let assets = vec![&s.env, s.usdc.clone()];
    assert_eq!(
        s.acct
            .try_start_inheritance(&s.gsig(0, GuardianAction::StartInheritance)),
        Err(Ok(Error::OwnerStillActive))
    );
    s.advance(180 * DAY);
    s.acct
        .start_inheritance(&s.gsig(0, GuardianAction::StartInheritance));
    s.advance(30 * DAY - 1);
    assert_eq!(
        s.acct.try_execute_inheritance(&assets),
        Err(Ok(Error::TooEarly))
    );
    s.advance(1);
    s.acct.execute_inheritance(&assets);
    assert_eq!(
        s.bal(&s.usdc, &s.heir),
        50_000 * USD,
        "only the committed heir"
    );
}

#[test]
fn owner_activity_voids_inheritance() {
    let s = Setup::new(1);
    s.advance(181 * DAY);
    s.acct
        .start_inheritance(&s.gsig(0, GuardianAction::StartInheritance));
    s.advance(DAY);
    // The owner signs anything: __check_auth records activity.
    assert_eq!(s.check(vec![&s.env]), Ok(()));
    s.advance(30 * DAY);
    assert_eq!(
        s.acct
            .try_execute_inheritance(&vec![&s.env, s.usdc.clone()]),
        Err(Ok(Error::OwnerStillActive))
    );
}

#[test]
fn voided_inheritance_claim_does_not_block_a_later_one() {
    // The owner was active during a claim, so it is void. If they later go
    // silent for good, a guardian must be able to start a new claim: a stale
    // claim must never lock the heir out.
    let s = Setup::new(1);
    let assets = vec![&s.env, s.usdc.clone()];
    s.advance(181 * DAY);
    s.acct
        .start_inheritance(&s.gsig(0, GuardianAction::StartInheritance));
    s.advance(DAY);
    assert_eq!(s.check(vec![&s.env]), Ok(()));
    // A live claim still blocks a second one...
    s.advance(10 * DAY);
    assert_eq!(
        s.acct
            .try_start_inheritance(&s.gsig(0, GuardianAction::StartInheritance)),
        Err(Ok(Error::OwnerStillActive)),
        "the owner was active 10 days ago"
    );
    // ...but 180 silent days later the void claim is replaced.
    s.advance(171 * DAY);
    s.acct
        .start_inheritance(&s.gsig(0, GuardianAction::StartInheritance));
    s.advance(30 * DAY);
    s.acct.execute_inheritance(&assets);
    assert_eq!(s.bal(&s.usdc, &s.heir), 50_000 * USD);
}

#[test]
fn after_inheritance_pays_out_a_later_deposit_can_only_follow_to_the_heir() {
    // The claim stays stored after it pays. A later deposit can be swept
    // again without a new wait, but only to the same committed heir, and the
    // owner coming back voids it.
    let s = Setup::new(1);
    let assets = vec![&s.env, s.usdc.clone()];
    s.advance(181 * DAY);
    s.acct
        .start_inheritance(&s.gsig(0, GuardianAction::StartInheritance));
    s.advance(30 * DAY);
    s.acct.execute_inheritance(&assets);
    assert_eq!(s.bal(&s.usdc, &s.heir), 50_000 * USD);
    StellarAssetClient::new(&s.env, &s.usdc)
        .mock_all_auths()
        .mint(&s.acct.address, &(300 * USD));
    s.acct.execute_inheritance(&assets);
    assert_eq!(s.bal(&s.usdc, &s.heir), 50_300 * USD);
    // The owner turns out to be alive: the old claim can't pay again.
    StellarAssetClient::new(&s.env, &s.usdc)
        .mock_all_auths()
        .mint(&s.acct.address, &(300 * USD));
    s.advance(DAY);
    assert_eq!(s.check(vec![&s.env]), Ok(()));
    assert_eq!(
        s.acct.try_execute_inheritance(&assets),
        Err(Ok(Error::OwnerStillActive))
    );
    assert_eq!(s.bal(&s.usdc, &s.acct.address), 300 * USD);
}

#[test]
fn live_inheritance_claim_blocks_a_second_one() {
    let s = Setup::new(2);
    s.advance(181 * DAY);
    s.acct
        .start_inheritance(&s.gsig(0, GuardianAction::StartInheritance));
    assert_eq!(
        s.acct
            .try_start_inheritance(&s.gsig(1, GuardianAction::StartInheritance)),
        Err(Ok(Error::ClaimExists))
    );
}

#[test]
fn owner_can_veto_inheritance_and_freeze_pauses_it() {
    let s = Setup::new(1);
    s.advance(181 * DAY);
    s.acct
        .start_inheritance(&s.gsig(0, GuardianAction::StartInheritance));
    s.acct
        .freeze(&FreezeAuth::Guardian(s.gsig(0, GuardianAction::Freeze)));
    s.advance(31 * DAY);
    assert_eq!(
        s.acct
            .try_execute_inheritance(&vec![&s.env, s.usdc.clone()]),
        Err(Ok(Error::Frozen))
    );
    s.env.mock_all_auths();
    s.acct.veto_inheritance();
    assert_eq!(s.acct.inheritance(), None);
}

// =========================================================================
// Config, storage, cost
// =========================================================================

#[test]
fn constructor_rejects_bad_config() {
    let s = Setup::new(1);
    let register = |c: Config| {
        std::panic::catch_unwind(std::panic::AssertUnwindSafe(|| {
            s.env.register(LifeboatAccount, (c,));
        }))
        .is_err()
    };
    let mut no_guardians = s.acct.config();
    no_guardians.guardians = Vec::new(&s.env);
    assert!(register(no_guardians));
    let mut dup = s.acct.config();
    dup.guardians.push_back(s.g[0].key_hash(&s.env));
    assert!(register(dup));
    let mut zero_delay = s.acct.config();
    zero_delay.limits.delay1 = 0;
    assert!(register(zero_delay));
    let mut no_owner = s.acct.config();
    no_owner.owners = Vec::new(&s.env);
    assert!(register(no_owner));
}

#[test]
fn state_survives_near_expiry_with_ttl_extension() {
    let s = Setup::new(1);
    s.env.mock_all_auths();
    let bob = Address::generate(&s.env);
    let id = s.acct.queue(&s.usdc, &bob, &(500 * USD));
    // Jump close to the end of the extended TTL, touch the entry, jump again.
    for _ in 0..3 {
        let l = s.env.ledger().get();
        s.env
            .ledger()
            .set_sequence_number(l.sequence_number + 100 * crate::storage::DAY_LEDGERS);
        assert!(
            s.acct.get_transfer(&id).is_some(),
            "entry still live (bumped on read)"
        );
    }
}

/// "Storage and archival": every write sets the TTL to exactly
/// `BUMP_TO`, and if nobody touches the account for longer than that, the
/// archived state comes back intact when it is restored (Protocol 23+
/// restores automatically on access; `stellar contract restore` does it
/// explicitly). Nothing resets: the freeze, the queued transfer and its
/// destination survive, and "missing" is never read as "allowed".
#[test]
fn archived_state_is_restored_intact_never_reset() {
    use soroban_sdk::testutils::storage::{Instance as _, Persistent as _};
    let s = Setup::new(1);
    s.env.mock_all_auths();
    let bob = Address::generate(&s.env);
    let id = s.acct.queue(&s.usdc, &bob, &(500 * USD));
    s.acct.freeze(&FreezeAuth::Owner);
    s.env.as_contract(&s.acct.address, || {
        assert_eq!(
            s.env.storage().instance().get_ttl(),
            crate::storage::BUMP_TO
        );
        assert_eq!(
            s.env
                .storage()
                .persistent()
                .get_ttl(&crate::storage::Key::Transfer(id)),
            crate::storage::BUMP_TO
        );
    });
    // Nobody touches the account for 30 days longer than its TTL.
    let l = s.env.ledger().sequence();
    s.env
        .ledger()
        .set_sequence_number(l + crate::storage::BUMP_TO + 30 * crate::storage::DAY_LEDGERS);
    // Restored with the same contents.
    assert!(s.acct.status().frozen, "still frozen after restore");
    let t = s.acct.get_transfer(&id).expect("queued transfer restored");
    assert_eq!((t.to.clone(), t.amount), (bob.clone(), 500 * USD));
    assert_eq!(t.status, TransferStatus::Pending);
    // ...and every rule still applies: a frozen account can't execute it.
    assert!(s.acct.try_execute(&id).is_err());
    // The owner's next signed action re-extends the TTL to the full window.
    s.acct.heartbeat();
    s.env.as_contract(&s.acct.address, || {
        assert!(s.env.storage().instance().get_ttl() >= crate::storage::BUMP_WHEN_BELOW);
    });
}

#[test]
fn cost_of_guardian_veto_and_passkey_auth() {
    let s = Setup::new(1);
    s.env.mock_all_auths();
    let bob = Address::generate(&s.env);
    let id = s.acct.queue(&s.usdc, &bob, &(500 * USD));
    let sig = s.gsig(0, GuardianAction::Veto(id));
    s.env.cost_estimate().budget().reset_default();
    s.acct.veto(&id, &sig);
    let veto_cpu = s.env.cost_estimate().budget().cpu_instruction_cost();
    s.env.cost_estimate().budget().reset_default();
    s.check(vec![&s.env, s.transfer_ctx(&s.usdc, &bob, 10 * USD)])
        .unwrap();
    let auth_cpu = s.env.cost_estimate().budget().cpu_instruction_cost();
    std::println!(
        "COST veto(ML-DSA-65) cpu={veto_cpu} | __check_auth(passkey+transfer+price) cpu={auth_cpu}"
    );
    assert!(
        veto_cpu < 100_000_000 && auth_cpu < 100_000_000,
        "fits the per-tx limit"
    );
}

#[test]
fn trap_tests_fail_only_because_of_the_signature() {
    // Controlled pair: identical call, nonce and expiry; only the signed
    // action differs. The wrong one aborts, the right one succeeds, so the
    // failure is the ML-DSA check and nothing else.
    let s = Setup::new(1);
    s.env.mock_all_auths();
    let bob = Address::generate(&s.env);
    let a = s.acct.queue(&s.usdc, &bob, &(500 * USD));
    let b = s.acct.queue(&s.usdc, &bob, &(500 * USD));
    let exp = s.env.ledger().sequence() + 50;
    let wrong = s.gsig_with(0, GuardianAction::Veto(a), 9, exp);
    assert_eq!(
        s.acct.try_veto(&b, &wrong).unwrap_err(),
        Err(soroban_sdk::InvokeError::Abort)
    );
    assert_eq!(
        s.acct.nonce(&s.g[0].key_hash(&s.env)),
        0,
        "failed call consumed nothing"
    );
    let right = s.gsig_with(0, GuardianAction::Veto(b), 9, exp);
    s.acct.veto(&b, &right);
    assert_eq!(
        s.acct.get_transfer(&b).unwrap().status,
        TransferStatus::Vetoed
    );
}

// =========================================================================
// v0.3.2: freeze revokes allowances; stale proposals; exact 24h cap
// =========================================================================

fn approve_ctx(s: &Setup, spender: &Address, amt: i128) -> Context {
    ctx(
        &s.env,
        &s.usdc,
        "approve",
        vec![
            &s.env,
            s.id.into_val(&s.env),
            spender.into_val(&s.env),
            amt.into_val(&s.env),
            5_000u32.into_val(&s.env),
        ],
    )
}

#[test]
fn freeze_revokes_allowances_given_before_it() {
    let s = Setup::new(1);
    let spender = Address::generate(&s.env);
    let thief = Address::generate(&s.env);
    // The owner approves 40 USDC: __check_auth counts it and records the spender.
    assert_eq!(
        s.check(vec![&s.env, approve_ctx(&s, &spender, 40 * USD)]),
        Ok(())
    );
    assert_eq!(s.acct.allowances().len(), 1);
    // The token-side allowance exists (created here with mocked owner auth).
    let usdc = TokenClient::new(&s.env, &s.usdc);
    s.env.mock_all_auths();
    usdc.approve(&s.id, &spender, &(40 * USD), &5_000);
    usdc.transfer_from(&spender, &s.id, &thief, &(5 * USD));
    assert_eq!(usdc.allowance(&s.id, &spender), 35 * USD);
    // Real auth from here on: no mocks. A guardian freezes.
    s.env.set_auths(&[]);
    s.acct
        .freeze(&FreezeAuth::Guardian(s.gsig(0, GuardianAction::Freeze)));
    assert_eq!(usdc.allowance(&s.id, &spender), 0, "freeze revoked it");
    assert_eq!(s.acct.allowances().len(), 0);
    // The spender can't draw on it any more.
    s.env.mock_all_auths();
    assert!(usdc
        .try_transfer_from(&spender, &s.id, &thief, &USD)
        .is_err());
    assert_eq!(s.bal(&s.usdc, &thief), 5 * USD);
}

#[test]
fn freeze_only_key_also_revokes_allowances() {
    let s = Setup::new(1);
    let spender = Address::generate(&s.env);
    assert_eq!(
        s.check(vec![&s.env, approve_ctx(&s, &spender, 10 * USD)]),
        Ok(())
    );
    let usdc = TokenClient::new(&s.env, &s.usdc);
    s.env.mock_all_auths();
    usdc.approve(&s.id, &spender, &(10 * USD), &5_000);
    s.env.set_auths(&[]);
    let exp = s.env.ledger().sequence() + 10;
    let d = s.acct.action_digest(&GuardianAction::Freeze, &1, &exp);
    s.acct.freeze(&FreezeAuth::FreezeKey(FreezeKeySig {
        signature: s.freeze_key.sign(&s.env, &d.to_array()),
        nonce: 1,
        expiry_ledger: exp,
    }));
    assert_eq!(usdc.allowance(&s.id, &spender), 0);
}

#[test]
fn revoking_an_allowance_untracks_it_and_the_list_is_bounded() {
    let s = Setup::new(1);
    let mut spenders = std::vec::Vec::new();
    for _ in 0..crate::storage::MAX_SPENDERS {
        let sp = Address::generate(&s.env);
        assert_eq!(s.check(vec![&s.env, approve_ctx(&s, &sp, USD)]), Ok(()));
        spenders.push(sp);
    }
    let one_more = Address::generate(&s.env);
    assert_eq!(
        s.check(vec![&s.env, approve_ctx(&s, &one_more, USD)]),
        Err(Error::TooManyAllowances)
    );
    // Revoking one frees a slot.
    assert_eq!(
        s.check(vec![&s.env, approve_ctx(&s, &spenders[0], 0)]),
        Ok(())
    );
    assert_eq!(s.acct.allowances().len(), crate::storage::MAX_SPENDERS - 1);
    assert_eq!(
        s.check(vec![&s.env, approve_ctx(&s, &one_more, USD)]),
        Ok(())
    );
}

#[test]
fn owner_proposal_made_before_a_freeze_is_void_after_unfreeze() {
    let s = Setup::new(1);
    s.env.mock_all_auths();
    let rogue_vault = Address::generate(&s.env);
    // A thief with the unlocked phone proposes a new vault; then the duress freeze lands.
    let id = s.acct.propose(&AdminChange::SetVault(rogue_vault.clone()));
    s.acct.freeze(&FreezeAuth::Owner);
    s.acct.unfreeze(&s.gsig(0, GuardianAction::Unfreeze));
    s.advance(2 * DAY + 1);
    assert!(s.acct.is_stale(&id));
    assert_eq!(s.acct.try_apply(&id, &None), Err(Ok(Error::ProposalStale)));
    assert_ne!(s.acct.config().vault, rogue_vault);
    // Anyone can close it, freeing the slot; a fresh proposal works normally.
    s.acct.drop_stale(&id);
    assert_eq!(
        s.acct.get_proposal(&id).unwrap().status,
        ProposalStatus::Stale
    );
    assert_eq!(s.acct.status().open_proposals, 0);
    let id2 = s.acct.propose(&AdminChange::SetVault(rogue_vault.clone()));
    assert_eq!(
        s.acct.try_drop_stale(&id2),
        Err(Ok(Error::ProposalNotStale))
    );
    s.advance(2 * DAY + 1);
    s.acct.apply(&id2, &None);
    assert_eq!(s.acct.config().vault, rogue_vault);
}

#[test]
fn owner_proposal_made_while_frozen_is_void_after_unfreeze() {
    let s = Setup::new(1);
    s.env.mock_all_auths();
    s.acct.freeze(&FreezeAuth::Owner);
    // Coerced while frozen: "raise the limits".
    let mut loose = default_limits();
    loose.instant_cap *= 10;
    let id = s.acct.propose(&AdminChange::SetLimits(loose));
    s.acct.unfreeze(&s.gsig(0, GuardianAction::Unfreeze));
    s.advance(2 * DAY + 1);
    assert_eq!(s.acct.try_apply(&id, &None), Err(Ok(Error::ProposalStale)));
}

#[test]
fn refreezing_an_already_frozen_account_keeps_the_unfreeze_proposal() {
    // A thief holding the freeze-only key can't reset the owner's 72h unfreeze.
    let s = Setup::new(1);
    s.env.mock_all_auths();
    s.acct.freeze(&FreezeAuth::Owner);
    let p = s.acct.propose(&AdminChange::Unfreeze);
    s.acct.freeze(&FreezeAuth::Owner);
    s.advance(3 * DAY);
    s.acct.apply(&p, &None);
    assert!(!s.acct.status().frozen);
}

#[test]
fn recovery_by_a_removed_guardian_cannot_apply() {
    let s = Setup::new(2);
    s.env.mock_all_auths();
    let new_key = Ed25519Key::from_seed([77; 32]);
    let owners = vec![&s.env, OwnerKey::Ed25519(new_key.public_key(&s.env))];
    let rec = s.acct.propose_recovery(
        &owners,
        &s.gsig(0, GuardianAction::ProposeRecovery(owners.clone())),
    );
    // The owner removes guardian 0 but forgets to cancel its recovery.
    let rm = s
        .acct
        .propose(&AdminChange::RemoveGuardian(s.g[0].key_hash(&s.env)));
    s.advance(7 * DAY);
    s.acct.apply(&rm, &None);
    assert_eq!(
        s.acct.try_apply(&rec, &None),
        Err(Ok(Error::ProposerNotGuardian))
    );
    assert_ne!(s.acct.config().owners, owners);
    s.acct.drop_stale(&rec);
}

#[test]
fn recovery_voids_everything_the_old_keys_left_queued() {
    let s = Setup::new(1);
    s.env.mock_all_auths();
    let rogue = Address::generate(&s.env);
    // The old (stolen) keys queue a heir change; the guardian recovers the account.
    let thief = s.acct.propose(&AdminChange::SetHeir(Some(rogue.clone())));
    let new_key = Ed25519Key::from_seed([77; 32]);
    let owners = vec![&s.env, OwnerKey::Ed25519(new_key.public_key(&s.env))];
    let rec = s.acct.propose_recovery(
        &owners,
        &s.gsig(0, GuardianAction::ProposeRecovery(owners.clone())),
    );
    s.advance(7 * DAY);
    s.acct.apply(&rec, &None);
    assert_eq!(
        s.acct.try_apply(&thief, &None),
        Err(Ok(Error::ProposalStale))
    );
    assert_ne!(s.acct.config().heir, Some(rogue));
}

#[test]
fn rolling_cap_holds_over_any_exact_24_hours() {
    let s = Setup::new(1);
    let bob = Address::generate(&s.env);
    let cap = default_limits().instant_cap;
    // Spend the whole cap at hh:59:59, then try again 23h00m01s later
    // (the next hour-index that a 24-slot ring would already have dropped).
    let l = s.env.ledger().get();
    s.advance(3_600 - l.timestamp % 3_600 - 1);
    assert_eq!(
        s.check(vec![&s.env, s.transfer_ctx(&s.usdc, &bob, cap)]),
        Ok(())
    );
    s.advance(23 * 3_600 + 2);
    assert_eq!(
        s.check(vec![&s.env, s.transfer_ctx(&s.usdc, &bob, USD)]),
        Err(Error::OverInstantCap),
        "less than 24h later the cap is still used up"
    );
    s.advance(3_600);
    assert_eq!(
        s.check(vec![&s.env, s.transfer_ctx(&s.usdc, &bob, USD)]),
        Ok(())
    );
}

#[test]
fn cost_of_a_freeze_that_revokes_the_maximum_allowances() {
    let s = Setup::new(1);
    let usdc = TokenClient::new(&s.env, &s.usdc);
    for _ in 0..crate::storage::MAX_SPENDERS {
        let sp = Address::generate(&s.env);
        assert_eq!(s.check(vec![&s.env, approve_ctx(&s, &sp, USD)]), Ok(()));
        s.env.mock_all_auths();
        usdc.approve(&s.id, &sp, &USD, &5_000);
    }
    s.env.set_auths(&[]);
    let sig = s.gsig(0, GuardianAction::Freeze);
    s.env.cost_estimate().budget().reset_default();
    s.acct.freeze(&FreezeAuth::Guardian(sig));
    let cpu = s.env.cost_estimate().budget().cpu_instruction_cost();
    std::println!("COST freeze(ML-DSA-65) revoking 8 allowances cpu={cpu}");
    assert!(cpu < 100_000_000, "fits the per-tx limit");
    assert_eq!(s.acct.allowances().len(), 0);
}
