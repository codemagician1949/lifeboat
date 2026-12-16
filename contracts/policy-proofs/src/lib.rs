//! Kani proofs for Lifeboat's policy arithmetic (CLAUDE.md §5.9 E2).
//!
//! `policy` below is *the same file* the contract compiles
//! (`lifeboat-common/src/policy.rs`), included by path, so these proofs are
//! about the shipped code, not a copy. Kani also checks every arithmetic
//! operation for overflow, every index for bounds, and that nothing panics.
//!
//! Run: `cargo kani -p policy-proofs` (all harnesses), see docs/STATUS.md.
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
    /// memcmp of 576 bytes, which would need a far higher unwind bound.)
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

    /// A ring seen from time `now`: each bucket is stamped with an hour
    /// within 128 hours either side of `now` (so every live, recently stale
    /// and future-stamped case occurs, including the 24h boundary) and holds
    /// 0..=255. `now` itself is any u64. These bounds keep the exact-sum
    /// assertion tractable for the SAT solver (a fully symbolic ring with
    /// u64 hours ran for hours without an answer); the logic under test
    /// (which bucket is live, stale-slot reuse, the window boundary, refusal
    /// leaving state untouched) doesn't depend on value width. Full-width
    /// i128 values, saturation and corrupt (negative) buckets are covered by
    /// `window_total_is_never_negative` and `negative_spend_or_cap_is_refused`.
    fn any_ring_near(now: u64) -> Ring {
        let now_hour = now / HOUR;
        let mut r = Ring::new();
        let mut i = 0;
        while i < BUCKETS {
            let d: i8 = kani::any();
            r.hour[i] = now_hour.wrapping_sub(d as i64 as u64);
            r.usd[i] = kani::any::<u8>() as i128;
            i += 1;
        }
        r
    }

    /// Rolling cap: a successful spend never leaves the 24h window above the
    /// cap and adds exactly the amount; a refused spend changes nothing.
    /// For every `now`, every ring above, amount 0..=255 and cap 0..=65_535
    /// (no overflow, no panic).
    #[kani::proof]
    #[kani::unwind(26)]
    fn rolling_cap_is_never_exceeded() {
        let now: u64 = kani::any();
        let mut r = any_ring_near(now);
        let before = r;
        let usd = kani::any::<u8>() as i128;
        let cap = kani::any::<u16>() as i128;
        if r.try_spend(now, usd, cap) {
            assert!(r.total(now) <= cap);
            assert!(r.total(now) == before.total(now) + usd);
        } else {
            assert!(same(&r, &before));
        }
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
