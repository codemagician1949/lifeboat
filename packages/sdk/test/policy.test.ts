import { describe, expect, test } from "bun:test";
import { predictTransfer, DEFAULT_LIMITS, USD } from "../src/index.ts";

const L = {
  instant_cap: DEFAULT_LIMITS.instantCap,
  contact_cap: DEFAULT_LIMITS.contactCap,
  tier1_max: DEFAULT_LIMITS.tier1Max,
  tier2_max: DEFAULT_LIMITS.tier2Max,
  delay1: DEFAULT_LIMITS.delay1,
  delay2: DEFAULT_LIMITS.delay2,
  delay3: DEFAULT_LIMITS.delay3,
  two_guardian_above: DEFAULT_LIMITS.twoGuardianAbove,
};
const base = { limits: L, instantLeft: 50n * USD, contactLeft: 500n * USD, activeContact: false, frozen: false, guardianCount: 1 };

describe("policy prediction mirrors the contract tiers", () => {
  test("instant within the allowance; contacts use their own bucket", () => {
    expect(predictTransfer({ ...base, amountUsd: 20n * USD }).outcome).toBe("instant");
    expect(predictTransfer({ ...base, amountUsd: 200n * USD }).outcome).toBe("queued");
    expect(predictTransfer({ ...base, amountUsd: 200n * USD, activeContact: true }).outcome).toBe("instant");
  });
  test("tiers: up to tier1 → delay1, up to tier2 → delay2, above or unpriced → delay3", () => {
    expect(predictTransfer({ ...base, amountUsd: DEFAULT_LIMITS.tier1Max }).delaySeconds).toBe(Number(DEFAULT_LIMITS.delay1));
    expect(predictTransfer({ ...base, amountUsd: DEFAULT_LIMITS.tier1Max + 1n }).delaySeconds).toBe(Number(DEFAULT_LIMITS.delay2));
    expect(predictTransfer({ ...base, amountUsd: DEFAULT_LIMITS.tier2Max + 1n }).delaySeconds).toBe(Number(DEFAULT_LIMITS.delay3));
    expect(predictTransfer({ ...base, amountUsd: null }).delaySeconds).toBe(Number(DEFAULT_LIMITS.delay3));
  });
  test("above the two-guardian threshold, one guardian can't release early", () => {
    const big = DEFAULT_LIMITS.twoGuardianAbove + 1n;
    expect(predictTransfer({ ...base, amountUsd: 500n * USD }).guardiansForEarlyRelease).toBe(1);
    expect(predictTransfer({ ...base, amountUsd: big }).guardiansForEarlyRelease).toBe(0);
    expect(predictTransfer({ ...base, amountUsd: big, guardianCount: 2 }).guardiansForEarlyRelease).toBe(2);
  });
  test("frozen blocks everything", () => {
    expect(predictTransfer({ ...base, amountUsd: 1n, frozen: true }).outcome).toBe("blocked");
  });
});

import { depositAddress, parseDepositAddress } from "../src/index.ts";
import { Address } from "@stellar/stellar-sdk";

describe("exchange deposit addresses (CAP-84 W…)", () => {
  test("round-trips and encodes as a muxed contract ScAddress", () => {
    const c = "CBR3O3IEFWAPH3E6BSC327LULL5K2NAEZTJ7CONUEXEL2DGKMRCLWI3X";
    const w = depositAddress(c, 42n);
    expect(w.startsWith("W")).toBe(true);
    expect(parseDepositAddress(w)).toEqual({ lifeboat: c, id: 42n });
    expect(Address.fromString(w).type).toBe("muxedContract");
  });
});
