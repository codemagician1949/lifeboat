import { describe, expect, test } from "bun:test";
import { Keypair, xdr } from "@stellar/stellar-sdk";
import { minimumBalance, sep5Keypair, signWithKey, walletKeyFrom } from "../src/migrate.ts";

// Test vector 1 from SEP-5 (stellar-protocol/ecosystem/sep-0005.md).
const PHRASE = "illness spike retreat truth genius clock brain pass fit cave bargain toe";

describe("SEP-5 recovery phrase → key", () => {
  test("account 0 and 1 match the SEP-5 vectors", () => {
    expect(sep5Keypair(PHRASE, 0).publicKey()).toBe("GDRXE2BQUC3AZNPVFSCEZ76NJ3WWL25FYFK6RGZGIEKWE4SOOHSUJUJ6");
    expect(sep5Keypair(PHRASE, 0).secret()).toBe("SBGWSG6BTNCKCOB3DIFBGCVMUPQFYPA2G4O34RMTB343OYPXU5DJDVMN");
    expect(sep5Keypair(PHRASE, 1).publicKey()).toBe("GBAW5XGWORWVFE2XTJYDTLDHXTY2Q2MO73HYCGB3XMFMQ562Q2W2GJQX");
  });
  test("extra spaces and capitals don't change the key", () => {
    expect(walletKeyFrom(`  ${PHRASE.toUpperCase().replace(/ /g, "   ")} `).publicKey()).toBe("GDRXE2BQUC3AZNPVFSCEZ76NJ3WWL25FYFK6RGZGIEKWE4SOOHSUJUJ6");
  });
  test("a secret key is accepted; typos and junk are refused", () => {
    const k = Keypair.random();
    expect(walletKeyFrom(k.secret()).publicKey()).toBe(k.publicKey());
    const typo = k.secret().slice(0, -1) + (k.secret().endsWith("A") ? "B" : "A");
    expect(() => walletKeyFrom(typo)).toThrow();
    expect(() => walletKeyFrom("one two three")).toThrow(/12 or 24 words/);
    expect(() => walletKeyFrom("GDRXE2BQUC3AZNPVFSCEZ76NJ3WWL25FYFK6RGZGIEKWE4SOOHSUJUJ6")).toThrow();
  });
});

describe("old account reserve", () => {
  const entry = (sub: number) =>
    new xdr.AccountEntry({
      accountId: xdr.PublicKey.publicKeyTypeEd25519(Keypair.random().rawPublicKey()),
      balance: 1_000_000_000n,
      seqNum: 1n,
      numSubEntries: sub,
      inflationDest: null,
      flags: 0,
      homeDomain: "",
      thresholds: new Uint8Array([1, 0, 0, 0]),
      signers: [],
      ext: xdr.AccountEntryExt.v0(),
    });
  test("2 base entries + 0.5 XLM per subentry", () => {
    expect(minimumBalance(entry(0))).toBe(10_000_000n);
    expect(minimumBalance(entry(1))).toBe(15_000_000n); // e.g. a USDC trustline
  });
});

test("signWithKey adds exactly one signature from that key", async () => {
  const { Account, BASE_FEE, Networks, Operation, TransactionBuilder } = await import("@stellar/stellar-sdk");
  const k = Keypair.random();
  const tx = new TransactionBuilder(new Account(k.publicKey(), "1"), { fee: BASE_FEE, networkPassphrase: Networks.TESTNET })
    .addOperation(Operation.bumpSequence({ bumpTo: "2" }))
    .setTimeout(60)
    .build();
  const signed = TransactionBuilder.fromXDR(signWithKey(tx.toXDR(), k, Networks.TESTNET), Networks.TESTNET);
  expect(signed.signatures.length).toBe(1);
  expect(k.verify(signed.hash(), signed.signatures[0]!.signature)).toBe(true);
});

test("sweepAssets keeps USDC only when the SAC id matches Circle's testnet issuer", async () => {
  const { Asset, Networks } = await import("@stellar/stellar-sdk");
  const { sweepAssets, USDC_TESTNET_ISSUER } = await import("../src/migrate.ts");
  const usdc = new Asset("USDC", USDC_TESTNET_ISSUER).contractId(Networks.TESTNET);
  expect(sweepAssets(Networks.TESTNET, { XLM: "CX", USDC: usdc }).map((a) => a.code)).toEqual(["XLM", "USDC"]);
  expect(sweepAssets(Networks.TESTNET, { XLM: "CX", USDC: "CSOMETHINGELSE" }).map((a) => a.code)).toEqual(["XLM"]);
});
