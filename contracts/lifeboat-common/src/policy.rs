//! Pure policy arithmetic: the rolling 24h USD cap, delay tiers, and the
//! "tighten instantly, loosen slowly" comparison.
//!
//! Nothing in this module touches the Soroban environment, so it can be unit
//! tested, property tested and model checked (Kani) on its own. Every
//! function is total: it never panics, and overflow is reported as a refusal.

/// USD amounts use 7 decimals (1 USD = 10_000_000), like Stellar assets.
pub const USD: i128 = 10_000_000;
pub const HOUR: u64 = 3_600;
pub const DAY: u64 = 24 * HOUR;
/// Number of one-hour buckets in the rolling window: the current hour plus
/// the 24 before it.
pub const BUCKETS: usize = 25;

/// A rolling 24h spend window made of one-hour buckets.
///
/// `hour[i]` is the absolute hour index (`timestamp / 3600`) that bucket `i`
/// holds, and `usd[i]` the USD spent in that hour. A bucket counts while its
/// hour is the current hour or one of the 24 before it, so a spend keeps
/// counting for between 24 and 25 hours. That makes the cap exact in the
/// safe direction: **no 24-hour period, wherever it starts, can contain more
/// than the cap** (two spends less than 24h apart are at most 24 hour-indices
/// apart, so the earlier one is always still counted). The cost is that a
/// spend frees up after 24-25h rather than exactly 24h.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct Ring {
    pub hour: [u64; BUCKETS],
    pub usd: [i128; BUCKETS],
}

impl Default for Ring {
    fn default() -> Self {
        Self::new()
    }
}

impl Ring {
    pub const fn new() -> Self {
        Ring {
            hour: [0; BUCKETS],
            usd: [0; BUCKETS],
        }
    }

    /// True if a bucket stamped `bucket_hour` still counts at `now_hour`.
    pub fn live(bucket_hour: u64, now_hour: u64) -> bool {
        bucket_hour <= now_hour && now_hour - bucket_hour < BUCKETS as u64
    }

    /// Total USD spent inside the window ending at `now` (seconds).
    /// Saturates instead of overflowing; returns `i128::MAX` if the stored
    /// state is corrupt (a negative bucket), which makes every spend fail.
    pub fn total(&self, now: u64) -> i128 {
        let now_hour = now / HOUR;
        let mut sum: i128 = 0;
        let mut i = 0;
        while i < BUCKETS {
            if Self::live(self.hour[i], now_hour) {
                let v = self.usd[i];
                if v < 0 {
                    return i128::MAX;
                }
                sum = sum.saturating_add(v);
            }
            i += 1;
        }
        sum
    }

    /// Records a spend of `usd` at time `now` if the window total stays
    /// `<= cap`. Returns `false` (and leaves the ring unchanged) otherwise.
    pub fn try_spend(&mut self, now: u64, usd: i128, cap: i128) -> bool {
        if usd < 0 || cap < 0 {
            return false;
        }
        let now_hour = now / HOUR;
        let total = self.total(now);
        let new_total = match total.checked_add(usd) {
            Some(t) => t,
            None => return false,
        };
        if new_total > cap {
            return false;
        }
        let slot = (now_hour % BUCKETS as u64) as usize;
        if self.hour[slot] != now_hour {
            // The slot holds an hour that is at least 24h old: recycle it.
            self.hour[slot] = now_hour;
            self.usd[slot] = 0;
        }
        // Cannot overflow: usd[slot] <= total and total + usd <= cap.
        self.usd[slot] += usd;
        true
    }
}

/// Spending limits and delay tiers. All USD values have 7 decimals and all
/// delays are in seconds.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct LimitsP {
    /// Rolling 24h cap for instant transfers to non-contacts.
    pub instant_cap: i128,
    /// Rolling 24h cap for instant transfers to active contacts.
    pub contact_cap: i128,
    /// Queued transfers up to this USD value wait `delay1`.
    pub tier1_max: i128,
    /// Queued transfers up to this USD value wait `delay2`; above it, `delay3`.
    pub tier2_max: i128,
    pub delay1: u64,
    pub delay2: u64,
    pub delay3: u64,
    /// Early approval of a transfer above this USD value needs 2 guardians.
    pub two_guardian_above: i128,
}

/// Default limits: $100 instant, $500 to contacts, 24h / 48h / 72h tiers at
/// $1,000 and $10,000, and 2 guardians for early release above $1,000.
pub const DEFAULT_LIMITS: LimitsP = LimitsP {
    instant_cap: 100 * USD,
    contact_cap: 500 * USD,
    tier1_max: 1_000 * USD,
    tier2_max: 10_000 * USD,
    delay1: DAY,
    delay2: 2 * DAY,
    delay3: 3 * DAY,
    two_guardian_above: 1_000 * USD,
};

/// Hard floor for every delay tier: a queued transfer always waits at least
/// one hour, so a misconfiguration can't turn the queue into an instant path.
pub const MIN_DELAY: u64 = HOUR;
/// Hard ceiling, so a delay can't be used to lock funds forever.
pub const MAX_DELAY: u64 = 30 * DAY;

impl LimitsP {
    /// Structural sanity: non-negative caps, ordered tiers, bounded delays.
    pub fn is_valid(&self) -> bool {
        self.instant_cap >= 0
            && self.contact_cap >= 0
            && self.tier1_max >= 0
            && self.tier2_max >= self.tier1_max
            && self.two_guardian_above >= 0
            && self.delay1 >= MIN_DELAY
            && self.delay2 >= self.delay1
            && self.delay3 >= self.delay2
            && self.delay3 <= MAX_DELAY
    }

    /// The delay a queued transfer of `usd` must wait. `None` means the
    /// value is unknown (unpriced token or refused oracle) and counts as
    /// +infinity, so it gets the longest tier.
    pub fn delay_for(&self, usd: Option<i128>) -> u64 {
        match usd {
            Some(v) if v <= self.tier1_max => self.delay1,
            Some(v) if v <= self.tier2_max => self.delay2,
            _ => self.delay3,
        }
    }

    /// How many distinct guardians must sign to release a transfer early.
    pub fn guardians_for_early_release(&self, usd: Option<i128>) -> u32 {
        match usd {
            Some(v) if v <= self.two_guardian_above => 1,
            _ => 2,
        }
    }

    /// True if `new` is at least as protective as `self` in every field:
    /// caps no higher, tiers no higher (so amounts reach longer delays
    /// sooner), delays no shorter, and the 2-guardian threshold no higher.
    /// Only such changes may apply instantly.
    pub fn is_tightening(&self, new: &LimitsP) -> bool {
        new.is_valid()
            && new.instant_cap <= self.instant_cap
            && new.contact_cap <= self.contact_cap
            && new.tier1_max <= self.tier1_max
            && new.tier2_max <= self.tier2_max
            && new.delay1 >= self.delay1
            && new.delay2 >= self.delay2
            && new.delay3 >= self.delay3
            && new.two_guardian_above <= self.two_guardian_above
    }
}

/// `now >= start + delay`, without overflow (an overflowing deadline is
/// never reached).
pub fn elapsed(now: u64, start: u64, delay: u64) -> bool {
    match start.checked_add(delay) {
        Some(deadline) => now >= deadline,
        None => false,
    }
}

/// USD value with 7 decimals of `amount` base units of a token with
/// `token_decimals` decimals at `price` (USD per whole token, 7 decimals).
/// `None` on overflow, a negative input, or absurd decimals: the caller
/// treats `None` as +infinity.
pub fn usd_value(amount: i128, token_decimals: u32, price: i128) -> Option<i128> {
    if amount < 0 || price < 0 || token_decimals > 38 {
        return None;
    }
    let scale = 10i128.checked_pow(token_decimals)?;
    amount.checked_mul(price)?.checked_div(scale)
}

/// Rescales a fixed-point value from `from` to `to` decimals (rounding
/// down). `None` on overflow or absurd decimals.
pub fn rescale(value: i128, from: u32, to: u32) -> Option<i128> {
    if from > 38 || to > 38 {
        return None;
    }
    if from >= to {
        value.checked_div(10i128.checked_pow(from - to)?)
    } else {
        value.checked_mul(10i128.checked_pow(to - from)?)
    }
}

#[cfg(test)]
mod tests {
    extern crate std;
    use super::*;

    #[test]
    fn ring_enforces_cap_within_window() {
        let mut r = Ring::new();
        let t0 = 1_000 * DAY;
        assert!(r.try_spend(t0, 60 * USD, 100 * USD));
        assert!(r.try_spend(t0 + 10, 40 * USD, 100 * USD));
        assert!(!r.try_spend(t0 + 20, 1, 100 * USD), "cap reached");
        assert_eq!(r.total(t0 + 20), 100 * USD);
    }

    #[test]
    fn ring_forgets_between_24_and_25_hours() {
        let mut r = Ring::new();
        let t0 = 1_000 * DAY + 59 * 60; // 00:59
        assert!(r.try_spend(t0, 100 * USD, 100 * USD));
        assert!(
            !r.try_spend(t0 + 24 * HOUR - 1, 1, 100 * USD),
            "never frees up inside 24 hours"
        );
        assert!(
            !r.try_spend(t0 + 24 * HOUR, 1, 100 * USD),
            "same hour-index 24h later: still counted (safe side)"
        );
        assert!(
            r.try_spend(t0 + 25 * HOUR - 59 * 60, 100 * USD, 100 * USD),
            "old bucket expired once its hour is 25 hour-indices back"
        );
    }

    #[test]
    fn ring_many_small_spends_hit_the_same_cap() {
        let mut r = Ring::new();
        let t0 = 500 * DAY;
        let mut ok = 0;
        for i in 0..200u64 {
            if r.try_spend(t0 + i * 60, USD, 100 * USD) {
                ok += 1;
            }
        }
        assert_eq!(ok, 100);
    }

    #[test]
    fn ring_rejects_negative_and_overflow() {
        let mut r = Ring::new();
        assert!(!r.try_spend(DAY, -1, 100));
        assert!(r.try_spend(DAY, i128::MAX - 1, i128::MAX));
        assert!(!r.try_spend(DAY, 2, i128::MAX));
    }

    #[test]
    fn ring_corrupt_bucket_blocks_spending() {
        let mut r = Ring::new();
        r.hour[0] = 0;
        r.usd[0] = -5;
        assert!(!r.try_spend(10, 1, 100));
    }

    #[test]
    fn tiers() {
        let l = DEFAULT_LIMITS;
        assert_eq!(l.delay_for(Some(150 * USD)), DAY);
        assert_eq!(l.delay_for(Some(1_000 * USD)), DAY);
        assert_eq!(l.delay_for(Some(1_000 * USD + 1)), 2 * DAY);
        assert_eq!(l.delay_for(Some(10_000 * USD + 1)), 3 * DAY);
        assert_eq!(l.delay_for(None), 3 * DAY, "unpriced waits the longest");
        assert_eq!(l.guardians_for_early_release(Some(999 * USD)), 1);
        assert_eq!(l.guardians_for_early_release(Some(1_001 * USD)), 2);
        assert_eq!(l.guardians_for_early_release(None), 2);
    }

    #[test]
    fn tightening_rules() {
        let l = DEFAULT_LIMITS;
        let mut lower = l;
        lower.instant_cap = 10 * USD;
        assert!(l.is_tightening(&lower));
        let mut higher = l;
        higher.instant_cap = 1_000 * USD;
        assert!(!l.is_tightening(&higher));
        let mut shorter = l;
        shorter.delay1 = 2 * HOUR;
        assert!(!l.is_tightening(&shorter));
        let mut broken = l;
        broken.delay1 = 0;
        assert!(
            !l.is_tightening(&broken),
            "invalid limits are never instant"
        );
        assert!(l.is_tightening(&l));
    }

    #[test]
    fn usd_math() {
        // 100 XLM (7 dp) at $0.12 (7 dp) = $12.
        assert_eq!(usd_value(100 * USD, 7, 1_200_000), Some(12 * USD));
        assert_eq!(usd_value(-1, 7, 1), None);
        assert_eq!(usd_value(i128::MAX, 7, 2), None);
        assert_eq!(rescale(12_029_723_947_883, 14, 7), Some(1_202_972));
        assert_eq!(rescale(12_030_964, 8, 7), Some(1_203_096));
        assert_eq!(rescale(5, 7, 18), Some(5 * 10i128.pow(11)));
        assert_eq!(rescale(1, 0, 39), None);
    }

    #[test]
    fn elapsed_never_overflows() {
        assert!(elapsed(10, 5, 5));
        assert!(!elapsed(9, 5, 5));
        assert!(!elapsed(u64::MAX, u64::MAX, 1));
    }
}
