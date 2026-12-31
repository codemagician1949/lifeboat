import { describe, expect, test } from "bun:test";
import { Account, Keypair, SorobanDataBuilder, StrKey, xdr } from "@stellar/stellar-sdk";
import { Chain, serialBySource } from "../src/chain.ts";

const cid = () => StrKey.encodeContract(Buffer.from(crypto.getRandomValues(new Uint8Array(32))));

/** A fake network: accepts a tx only with the next sequence number, confirms it a little later. */
function fakeNetwork(key: Keypair, opts: { tryAgainFirst?: number; badSeqFirst?: number } = {}) {
  let seq = 100n;
  let tryAgain = opts.tryAgainFirst ?? 0;
  let badSeq = opts.badSeqFirst ?? 0;
  let inFlight = 0;
  let maxInFlight = 0;
  const done = new Map<string, number>();
  const sends: string[] = [];
  const server = {
    getAccount: async () => new Account(key.publicKey(), seq.toString()),
    simulateTransaction: async () => ({
      latestLedger: 1,
      minResourceFee: "100",
      transactionData: new SorobanDataBuilder(),
      result: { auth: [], retval: xdr.ScVal.scvVoid() },
      events: [],
      _parsed: true,
    }),
    sendTransaction: async (tx: { sequence: string; hash: () => Buffer }) => {
      const hash = tx.hash().toString("hex");
      sends.push(tx.sequence);
      if (tryAgain-- > 0) return { status: "TRY_AGAIN_LATER", hash };
      if (badSeq-- > 0) {
        const errorResult = new xdr.TransactionResult({ feeCharged: 100n, result: xdr.TransactionResultResult.txBadSeq(), ext: xdr.TransactionResultExt.v0() } as never);
        return { status: "ERROR", hash, errorResult };
      }
      if (BigInt(tx.sequence) !== seq + 1n) return { status: "TRY_AGAIN_LATER", hash };
      inFlight++;
      maxInFlight = Math.max(maxInFlight, inFlight);
      seq += 1n;
      done.set(hash, Date.now() + 30);
      return { status: "PENDING", hash };
    },
    getTransaction: async (hash: string) => {
      const at = done.get(hash);
      if (at === undefined || Date.now() < at) return { status: "NOT_FOUND" };
      if (done.delete(hash)) inFlight--;
      return { status: "SUCCESS", ledger: 2 };
    },
  };
  const chain = new Chain("https://fake.invalid", "Test SDF Network ; September 2015");
  Object.defineProperty(chain, "server", { value: server });
  return { chain, sends, stats: () => ({ maxInFlight, seq }) };
}

describe("chain: one sponsor key, many requests at once", () => {
  test("5 concurrent submissions from one key all land, one at a time, each with its own sequence", async () => {
    const key = Keypair.random();
    const net = fakeNetwork(key);
    const results = await Promise.all(Array.from({ length: 5 }, () => net.chain.invoke(key, cid(), "transfer", [])));
    expect(results).toHaveLength(5);
    expect(new Set(results.map((r) => r.hash)).size).toBe(5);
    expect(net.stats().maxInFlight).toBe(1);
    expect(net.stats().seq).toBe(105n);
    expect(net.sends).toEqual(["101", "102", "103", "104", "105"]);
  }, 20_000);

  test("TRY_AGAIN_LATER is rebuilt and resubmitted, not waited on until a timeout", async () => {
    const key = Keypair.random();
    const net = fakeNetwork(key, { tryAgainFirst: 1 });
    const r = await net.chain.invoke(key, cid(), "transfer", []);
    expect(r.ledger).toBe(2);
    expect(net.sends).toEqual(["101", "101"]);
  }, 20_000);

  test("a stale sequence number (txBadSeq) is rebuilt and resubmitted too", async () => {
    const key = Keypair.random();
    const net = fakeNetwork(key, { badSeqFirst: 1 });
    expect((await net.chain.invoke(key, cid(), "transfer", [])).ledger).toBe(2);
    expect(net.sends).toHaveLength(2);
  }, 20_000);

  test("a failed job doesn't block the next one from the same key", async () => {
    const order: string[] = [];
    const a = serialBySource("K", async () => {
      order.push("a");
      throw new Error("boom");
    });
    const b = serialBySource("K", async () => (order.push("b"), "ok"));
    await expect(a).rejects.toThrow("boom");
    expect(await b).toBe("ok");
    expect(order).toEqual(["a", "b"]);
  });
});
