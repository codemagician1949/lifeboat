//! Kani proofs for Lifeboat's policy arithmetic.
//!
//! `policy` below is *the same file* the contract compiles
//! (`lifeboat-common/src/policy.rs`), included by path, so these proofs are
//! about the shipped code, not a copy. Kani also checks every arithmetic
//! operation for overflow, every index for bounds, and that nothing panics.
//!
//! Run: `cargo kani -p policy-proofs -j 4 --output-format terse` (all 33 harnesses, ~10 min), see docs/STATUS.md.
#![no_std]

#[path = "../../lifeboat-common/src/policy.rs"]
pub mod policy;

#[cfg(kani)]
mod proofs {
    use super::policy::*;

    fn any_limits() -> LimitsP {
        LimitsP {
            instant_cap: kani::any(),
            contact_cap: kani::any(),
            tier1_max: kani::any(),
            tier2_max: kani::any(),
            delay1: kani::any(),
            delay2: kani::any(),
            delay3: kani::any(),
            two_guardian_above: kani::any(),
        }
    }

    /// Bucket-by-bucket equality. (`==` on the arrays lowers to a byte-wise
    /// memcmp of 600 bytes, which would need a far higher unwind bound.)
    fn same(a: &Ring, b: &Ring) -> bool {
        let mut i = 0;
        while i < BUCKETS {
            if a.hour[i] != b.hour[i] || a.usd[i] != b.usd[i] {
                return false;
            }
            i += 1;
        }
        true
    }

    fn any_ring() -> Ring {
        Ring {
            hour: kani::any(),
            usd: kani::any(),
        }
    }

    /// A *well-formed* ring seen from time `now`: bucket `i` holds an hour
    /// that is `i` modulo `BUCKETS` (25), at most 3 days before or 2 days after the
    /// current day (live, recently stale and future-stamped buckets all
    /// occur, including the 24h boundary), and 0..=255 USD.
    ///
    /// Well-formed is the only kind of ring the contract can hold: it starts
    /// from `Ring::new()` (all empty) and only `try_spend` changes it, which
    /// writes bucket `now_hour % BUCKETS` with hour `now_hour`. Each rolling-cap
    /// harness below asserts that frame property too, so the invariant is
    /// re-established by the same proof. (A ring that breaks the invariant,
    /// e.g. hour `h` stored in bucket `(h + 1) % BUCKETS`, can lose a live bucket
    /// when its slot is recycled; Kani finds that counterexample at once.)
    fn wf_ring_near(now: u64) -> Ring {
        let now_hour = now / HOUR;
        let base = now_hour - now_hour % BUCKETS as u64;
        let mut r = Ring::new();
        let mut i = 0;
        while i < BUCKETS {
            let k: i8 = kani::any();
            kani::assume((-3..=2).contains(&k));
            r.hour[i] = base
                .wrapping_add(i as u64)
                .wrapping_add((k as i64 * BUCKETS as i64) as u64);
            r.usd[i] = kani::any::<u8>() as i128;
            i += 1;
        }
        r
    }

    /// Rolling cap at time `now`, for every well-formed ring, amount
    /// 0..=255 and cap 0..=65_535: a successful spend never leaves the rolling
    /// window above the cap, adds exactly the amount, and changes only
    /// bucket `now_hour % BUCKETS` (stamped `now_hour`, so the ring stays well
    /// formed); a refused spend changes nothing. No overflow, no panic.
    fn rolling_cap_at(now: u64) {
        let mut r = wf_ring_near(now);
        let before = r;
        let usd = kani::any::<u8>() as i128;
        let cap = kani::any::<u16>() as i128;
        if r.try_spend(now, usd, cap) {
            assert!(r.total(now) <= cap);
            assert!(r.total(now) == before.total(now) + usd);
            let now_hour = now / HOUR;
            let s = (now_hour % BUCKETS as u64) as usize;
            assert!(r.hour[s] == now_hour);
            let mut i = 0;
            while i < BUCKETS {
                if i != s {
                    assert!(r.hour[i] == before.hour[i] && r.usd[i] == before.usd[i]);
                }
                i += 1;
            }
        } else {
            assert!(same(&r, &before));
        }
    }

    /// One harness per position of the current hour in the ring (`now` is
    /// fixed per harness; the ring, amount and cap are symbolic). The policy
    /// depends on `now` only through `now_hour % BUCKETS` and each bucket's hour
    /// *relative to* `now_hour`, so these 25 cover every slot; a fully
    /// symbolic `now` puts two 64-bit dividers in front of the solver and
    /// didn't finish. `rolling_cap_first_day` covers hours near 0, where
    /// `now_hour - 24` would wrap.
    macro_rules! rolling_cap_slots {
        ($($name:ident = $slot:expr;)*) => {$(
            #[kani::proof]
            #[kani::unwind(26)]
            fn $name() {
                rolling_cap_at((1_000_000 * BUCKETS as u64 + $slot) * HOUR + 1_799);
            }
        )*};
    }
    rolling_cap_slots! {
        rolling_cap_slot_00 = 0; rolling_cap_slot_01 = 1; rolling_cap_slot_02 = 2;
        rolling_cap_slot_03 = 3; rolling_cap_slot_04 = 4; rolling_cap_slot_05 = 5;
        rolling_cap_slot_06 = 6; rolling_cap_slot_07 = 7; rolling_cap_slot_08 = 8;
        rolling_cap_slot_09 = 9; rolling_cap_slot_10 = 10; rolling_cap_slot_11 = 11;
        rolling_cap_slot_12 = 12; rolling_cap_slot_13 = 13; rolling_cap_slot_14 = 14;
        rolling_cap_slot_15 = 15; rolling_cap_slot_16 = 16; rolling_cap_slot_17 = 17;
        rolling_cap_slot_18 = 18; rolling_cap_slot_19 = 19; rolling_cap_slot_20 = 20;
        rolling_cap_slot_21 = 21; rolling_cap_slot_22 = 22; rolling_cap_slot_23 = 23;
        rolling_cap_slot_24 = 24;
    }

    /// The window is a true 24h window in the safe direction: a spend at
    /// any time `t1` is still counted at every later time `t2` less than
    /// 24 hours after it. So no 24-hour period can hold more than the cap.
    #[kani::proof]
    fn spend_counts_for_a_full_24_hours() {
        let t1: u64 = kani::any();
        let dt: u64 = kani::any();
        kani::assume(dt < DAY);
        kani::assume(t1 <= u64::MAX - dt);
        assert!(Ring::live(t1 / HOUR, (t1 + dt) / HOUR));
    }

    #[kani::proof]
    #[kani::unwind(26)]
    fn rolling_cap_first_day() {
        rolling_cap_at(17 * HOUR + 59);
    }

    /// Negative amounts and caps are always refused and change nothing,
    /// for every ring state (full i128 range) and time.
    #[kani::proof]
    #[kani::unwind(26)]
    fn negative_spend_or_cap_is_refused() {
        let mut r = any_ring();
        let before = r;
        let now: u64 = kani::any();
        let usd: i128 = kani::any();
        let cap: i128 = kani::any();
        kani::assume(usd < 0 || cap < 0);
        assert!(!r.try_spend(now, usd, cap));
        assert!(same(&r, &before));
    }

    /// Total is never negative (a corrupt bucket reads as i128::MAX: blocks spending).
    #[kani::proof]
    #[kani::unwind(26)]
    fn window_total_is_never_negative() {
        let r = any_ring();
        let now: u64 = kani::any();
        assert!(r.total(now) >= 0);
    }

    /// Tier selection: valid limits give a delay between MIN_DELAY and
    /// MAX_DELAY, bigger amounts never wait less, and an unknown price waits
    /// the longest.
    #[kani::proof]
    fn delay_tiers_are_monotone_and_bounded() {
        let l = any_limits();
        kani::assume(l.is_valid());
        let a: i128 = kani::any();
        let b: i128 = kani::any();
        kani::assume(a <= b);
        let (da, db, dn) = (
            l.delay_for(Some(a)),
            l.delay_for(Some(b)),
            l.delay_for(None),
        );
        assert!(da <= db);
        assert!(db <= dn);
        assert!(da >= MIN_DELAY && dn <= MAX_DELAY);
    }

    /// Early release: never fewer guardians for a bigger amount, and an
    /// unknown price always needs 2.
    #[kani::proof]
    fn early_release_guardians_are_monotone() {
        let l = any_limits();
        let a: i128 = kani::any();
        let b: i128 = kani::any();
        kani::assume(a <= b);
        let (ga, gb) = (
            l.guardians_for_early_release(Some(a)),
            l.guardians_for_early_release(Some(b)),
        );
        assert!(ga <= gb && (1..=2).contains(&ga) && (1..=2).contains(&gb));
        assert!(l.guardians_for_early_release(None) == 2);
    }

    /// "Tighten instantly, loosen slowly": anything accepted as a tightening
    /// is at least as protective for *every* amount: no lower delay, no fewer
    /// guardians, no higher caps.
    #[kani::proof]
    fn a_tightening_never_loosens_anything() {
        let old = any_limits();
        let new = any_limits();
        kani::assume(old.is_tightening(&new));
        let usd: Option<i128> = if kani::any() { Some(kani::any()) } else { None };
        assert!(new.delay_for(usd) >= old.delay_for(usd));
        assert!(new.guardians_for_early_release(usd) >= old.guardians_for_early_release(usd));
        assert!(new.instant_cap <= old.instant_cap && new.contact_cap <= old.contact_cap);
        assert!(new.is_valid());
    }

    /// Delay checks: `elapsed` never overflows, and when it says yes the full
    /// delay has really passed.
    #[kani::proof]
    fn elapsed_means_the_delay_has_passed() {
        let (now, start, delay): (u64, u64, u64) = (kani::any(), kani::any(), kani::any());
        if elapsed(now, start, delay) {
            assert!(now >= start && now - start >= delay);
        }
    }

    /// Pricing math never panics or overflows; a result is never negative.
    #[kani::proof]
    #[kani::unwind(40)]
    fn usd_value_is_total() {
        let (amount, dec, price): (i128, u32, i128) = (kani::any(), kani::any(), kani::any());
        if let Some(v) = usd_value(amount, dec, price) {
            assert!(v >= 0);
        }
    }

    #[kani::proof]
    #[kani::unwind(40)]
    fn rescale_is_total() {
        let (v, from, to): (i128, u32, u32) = (kani::any(), kani::any(), kani::any());
        let _ = rescale(v, from, to);
    }
}
