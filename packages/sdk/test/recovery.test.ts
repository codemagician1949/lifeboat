import { expect, test } from "bun:test";
import { ownerListIncludes, parseRecoveryCode, recoveryCode } from "../src/recovery.ts";

const account = "CBUOWJQWGKAS53X6U277PXKZURDYYK6T7ILRAUP7OLPQRJYX2VGCAW2Q";
const passkey = new Uint8Array(65).fill(7);
passkey[0] = 4;
const ed = new Uint8Array(32).fill(9);

test("recovery code round-trips passkey and ed25519 owners", () => {
  const code = recoveryCode({ account, owners: [{ passkey }, { ed25519: ed }] });
  expect(code.startsWith(`lifeboat-recover:${account}:p04`)).toBe(true);
  const r = parseRecoveryCode(code);
  expect(r.account).toBe(account);
  expect(r.owners).toEqual([{ passkey }, { ed25519: ed }]);
});

test("rejects bad codes", () => {
  expect(() => parseRecoveryCode("lifeboat-recover:GABC:e00")).toThrow();
  expect(() => parseRecoveryCode(`lifeboat-recover:${account}:e1234`)).toThrow(/owner key/);
  // An uncompressed P-256 key must start with 04.
  expect(() => parseRecoveryCode(`lifeboat-recover:${account}:p05${"00".repeat(64)}`)).toThrow(/owner key/);
  expect(() => parseRecoveryCode(`lifeboat-recover:${account}:${Array(4).fill(`e${"11".repeat(32)}`).join(",")}`)).toThrow(/1 to 3/);
  expect(() => parseRecoveryCode("lifeboat:abc")).toThrow();
});

test("ownerListIncludes matches config().owners as decoded from the chain", () => {
  const owners = [["Ed25519", Buffer.from(ed)], ["Passkey", Buffer.from(passkey)]];
  expect(ownerListIncludes(owners, { ed25519: ed })).toBe(true);
  expect(ownerListIncludes(owners, { passkey })).toBe(true);
  expect(ownerListIncludes(owners, { ed25519: new Uint8Array(32) })).toBe(false);
});
