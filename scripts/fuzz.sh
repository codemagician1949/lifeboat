#!/usr/bin/env bash
# Runs the cargo-fuzz targets on stable Rust (no nightly needed).
#  - RUSTC_BOOTSTRAP=1 lets stable accept cargo-fuzz's -Z flags.
#  - "-s none": no sanitizer (the contracts are safe Rust; we hunt logic bugs).
#  - dynamic_lookup: OpenZeppelin's stellar-accounts crate also builds a cdylib,
#    which can't resolve libFuzzer's coverage symbols at its own link step on macOS.
# Usage: scripts/fuzz.sh [seconds per target, default 60]
set -euo pipefail
SECS="${1:-60}"
cd "$(dirname "$0")/../fuzz"
export RUSTC_BOOTSTRAP=1
export RUSTFLAGS="${RUSTFLAGS:-} -Clink-arg=-Wl,-undefined,dynamic_lookup"
for t in check_auth_signature check_auth_contexts; do
  echo "== fuzz $t (${SECS}s)"
  cargo fuzz run "$t" -s none -- -max_total_time="$SECS" 2>&1 | grep -E "DONE|Done|panicked|violated" | tail -2
done
