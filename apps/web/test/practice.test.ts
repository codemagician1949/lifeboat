import { expect, test } from "bun:test";
import { practiceExitBlocker, storable } from "../src/lib/practice.ts";

const LOCAL = "aa".repeat(32);
const REMOTE = "bb".repeat(32);
const KIT = "0123456789abcdef".repeat(4);

test("can't leave practice mode while the only guardian key is on this phone", () => {
  expect(practiceExitBlocker([LOCAL], LOCAL, KIT, KIT.slice(0, 8))).toContain("guardian on their own phone");
});
test("can't leave practice mode without proving the Recovery Kit is written down", () => {
  expect(practiceExitBlocker([LOCAL, REMOTE], LOCAL, KIT, "")).toContain("first 8 characters");
  expect(practiceExitBlocker([LOCAL, REMOTE], LOCAL, KIT, "0123456")).toContain("first 8 characters");
  expect(practiceExitBlocker([LOCAL, REMOTE], LOCAL, KIT, "deadbeef")).toContain("first 8 characters");
});
test("with a remote guardian and the kit typed, it's allowed (spaces and case ignored)", () => {
  expect(practiceExitBlocker([LOCAL, REMOTE], LOCAL, KIT, "0123 4567")).toBeNull();
  expect(practiceExitBlocker([REMOTE], LOCAL, KIT, "0123456789AB")).toBeNull();
});
test("outside practice mode a recovery key is never stored", () => {
  expect(storable({ practice: false, recoverySeed: KIT }).recoverySeed).toBe("");
  expect(storable({ recoverySeed: KIT }).recoverySeed).toBe(KIT);
});
