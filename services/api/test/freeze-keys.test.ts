import { expect, test } from "bun:test";
import { Database } from "bun:sqlite";
import { FreezeKeys } from "../src/freeze-keys.ts";

const ACCT = "C" + "A".repeat(55);
const SEED = "11".repeat(32);

/** FreezeKeys with the on-chain key check stubbed: accepts SEED only. */
function keys() {
  const fk = new FreezeKeys(new Database(":memory:"), {} as never, {} as never);
  (fk as unknown as { check: (a: string, s: string) => Promise<void> }).check = async (_a, s) => {
    if (s !== SEED) throw new Error("that is not this account's freeze-only key");
  };
  return fk;
}

test("a link code needs the freeze-only key and chat freezing on", async () => {
  const fk = keys();
  await expect(fk.link(ACCT, "22".repeat(32))).rejects.toThrow("freeze-only key");
  await expect(fk.link(ACCT, SEED)).rejects.toThrow("turn on chat freezing first");
  await fk.optIn(ACCT, SEED);
  const { code } = await fk.link(ACCT, SEED);
  expect(code).toMatch(/^[A-Za-z0-9_-]{20}$/);
});

test("a link code works once", async () => {
  const fk = keys();
  await fk.optIn(ACCT, SEED);
  const { code } = await fk.link(ACCT, SEED);
  expect(fk.redeem(code)).toBe(ACCT);
  expect(fk.redeem(code)).toBeNull();
  expect(fk.redeem("not-a-real-code-at-all")).toBeNull();
});

test("opting out voids unused link codes", async () => {
  const fk = keys();
  await fk.optIn(ACCT, SEED);
  const { code } = await fk.link(ACCT, SEED);
  await fk.optOut(ACCT, SEED);
  expect(fk.redeem(code)).toBeNull();
});

test("an expired code links nothing", async () => {
  const fk = keys();
  await fk.optIn(ACCT, SEED);
  const { code } = await fk.link(ACCT, SEED);
  const real = Date.now;
  Date.now = () => real() + 25 * 3600_000;
  try {
    expect(fk.redeem(code)).toBeNull();
  } finally {
    Date.now = real;
  }
});
