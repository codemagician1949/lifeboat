import { expect, test } from "bun:test";
import { Ed25519Key, checkConsent, signConsent } from "../src/index.ts";

const key = new Ed25519Key(new Uint8Array(32).fill(7));
const other = new Ed25519Key(new Uint8Array(32).fill(8));
const ACCT = "C" + "A".repeat(55);

test("owner consent: right key accepted; wrong key, stale, replayed or re-targeted refused", () => {
  const now = 1_800_000_000_000;
  const c = signConsent(key, ACCT, "keeper:on", now);
  expect(checkConsent(c, "keeper:on", key.publicKey, now)).toBeNull();
  expect(checkConsent(c, "keeper:on", other.publicKey, now)).toContain("doesn't match");
  expect(checkConsent(c, "keeper:off", key.publicKey, now)).toBe("wrong action");
  expect(checkConsent(c, "keeper:on", key.publicKey, now + 6 * 60_000)).toContain("too old");
  expect(checkConsent(c, "keeper:on", key.publicKey, now, now)).toBe("consent already used");
  expect(checkConsent({ ...c, account: "C" + "B".repeat(55) }, "keeper:on", key.publicKey, now)).toContain("doesn't match");
  expect(checkConsent(c, "keeper:on", null, now)).toContain("no freeze-only key");
});
