//! Fuzz the signature decoding path: arbitrary bytes as the `signature`
//! argument (decoded as an XDR ScVal when they parse, else passed as Bytes).
//! It must never authorize anything.
#![no_main]
use libfuzzer_sys::fuzz_target;
use soroban_sdk::{xdr::{Limits, ReadXdr, ScVal}, Bytes, BytesN, IntoVal, TryFromVal, Val, Vec};

#[path = "common.rs"]
mod common;

fuzz_target!(|data: &[u8]| {
    let w = common::world();
    let payload = BytesN::from_array(&w.env, &[7; 32]);
    let val: Val = match ScVal::from_xdr(data, Limits::len(4096)) {
        Ok(sc) => match Val::try_from_val(&w.env, &sc) {
            Ok(v) => v,
            Err(_) => return,
        },
        Err(_) => Bytes::from_slice(&w.env, data).into_val(&w.env),
    };
    let r = w.env.try_invoke_contract_check_auth::<lifeboat_account::types::Error>(&w.id, &payload, val, &Vec::new(&w.env));
    assert!(r.is_err(), "random signature bytes authorized the account");
});
