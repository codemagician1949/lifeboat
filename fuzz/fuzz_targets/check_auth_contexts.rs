//! Fuzz `__check_auth` with arbitrary authorization contexts and a valid
//! owner signature. Oracle (default deny): an `Ok` is only acceptable when
//! every context is the account itself, or a well-formed transfer/approve
//! *from the account* of a *priced* token within the cap.
#![no_main]
use arbitrary::Arbitrary;
use libfuzzer_sys::fuzz_target;
use soroban_sdk::{auth::{Context, ContractContext}, testutils::Address as _, Address, BytesN, IntoVal, Symbol, Val, Vec};

#[path = "common.rs"]
mod common;

#[derive(Arbitrary, Debug)]
enum Target { Account, Usdc, Junk, Stranger }

#[derive(Arbitrary, Debug)]
enum Arg { From, Stranger, Amount(i128), U32(u32), Sym(u8) }

#[derive(Arbitrary, Debug)]
struct Ctx { target: Target, func: u8, args: std::vec::Vec<Arg> }

const FUNCS: [&str; 6] = ["transfer", "approve", "burn", "transfer_from", "swap", "queue"];

fuzz_target!(|ctxs: std::vec::Vec<Ctx>| {
    if ctxs.len() > 4 { return; }
    let w = common::world();
    let stranger = Address::generate(&w.env);
    let mut contexts: Vec<Context> = Vec::new(&w.env);
    let mut must_deny = false;
    for c in &ctxs {
        let contract = match c.target { Target::Account => w.id.clone(), Target::Usdc => w.usdc.clone(), Target::Junk => w.junk.clone(), Target::Stranger => stranger.clone() };
        let f = FUNCS[(c.func as usize) % FUNCS.len()];
        let mut args: Vec<Val> = Vec::new(&w.env);
        for a in c.args.iter().take(5) {
            args.push_back(match a {
                Arg::From => w.id.into_val(&w.env),
                Arg::Stranger => stranger.into_val(&w.env),
                Arg::Amount(x) => x.into_val(&w.env),
                Arg::U32(x) => x.into_val(&w.env),
                Arg::Sym(x) => Symbol::new(&w.env, if x % 2 == 0 { "a" } else { "b" }).into_val(&w.env),
            });
        }
        let is_self = matches!(c.target, Target::Account);
        let token_fn = f == "transfer" || f == "approve";
        let priced = matches!(c.target, Target::Usdc);
        let from_us = matches!(c.args.first(), Some(Arg::From));
        if !is_self && !(token_fn && from_us && (priced || matches!(c.args.get(2), Some(Arg::Amount(0))) && f == "approve")) {
            must_deny = true;
        }
        contexts.push_back(Context::Contract(ContractContext { contract, fn_name: Symbol::new(&w.env, f), args }));
    }
    let payload = BytesN::from_array(&w.env, &[7; 32]);
    let sig = common::owner_sig(&w, &payload);
    let r = w.env.try_invoke_contract_check_auth::<lifeboat_account::types::Error>(&w.id, &payload, sig.into_val(&w.env), &contexts);
    if must_deny {
        assert!(r.is_err(), "default deny violated: {ctxs:?}");
    }
});
