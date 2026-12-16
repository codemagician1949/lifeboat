import { describe, expect, test } from "bun:test";
import { Keypair, xdr } from "@stellar/stellar-sdk";
import { CCTP_TESTNET, scval as sv } from "@lifeboat/sdk";
import { Relayer, RelayError, type Deployments } from "../src/index.ts";
import fx from "../../../packages/sdk/test/fixtures/cctp.json";

const LIFEBOAT = "CDQG2L4XOFILIFCJG6PJE6B23PR2XADLN6TSTBFOFGOFIFTRQZN246U3"; // forwardTo in the fixture
const d = { factory: "CF", assets: {}, wasm: {} } as unknown as Deployments;

class TestRelayer extends Relayer {
  constructor(private lifeboats: string[], public sent: string[] = []) {
    super(
      {
        invokeSigned: async (_k: unknown, c: string, f: string) => {
          sent.push(`${c}.${f}`);
          return { hash: "h", ledger: 1, returnValue: null };
        },
      } as never,
      Keypair.random(),
      d,
    );
  }
  override async kind(c: string) {
    return this.lifeboats.includes(c) ? ("account" as const) : ("other" as const);
  }
}

const b64 = (v: xdr.ScVal) => v.toXDR("base64");
const msg = Buffer.from(fx.message, "hex");
const mint = (args: xdr.ScVal[], fn = "mint_and_forward") => ({ contract: CCTP_TESTNET.stellar.forwarder, fn, args: args.map(b64), auth: [] });

describe("relayer: CCTP deposits", () => {
  test("sponsors mint_and_forward into a Lifeboat", async () => {
    const r = new TestRelayer([LIFEBOAT]);
    await r.relay(mint([sv.bytes(msg), sv.bytes(new Uint8Array(65))]), "1.1.1.1");
    expect(r.sent).toEqual([`${CCTP_TESTNET.stellar.forwarder}.mint_and_forward`]);
  });

  test("refuses a mint that forwards anywhere else", async () => {
    const r = new TestRelayer([]);
    const e = await r.relay(mint([sv.bytes(msg), sv.bytes(new Uint8Array(65))]), "1.1.1.1").catch((x) => x);
    expect(e).toBeInstanceOf(RelayError);
    expect((e as RelayError).status).toBe(403);
    expect(r.sent).toEqual([]);
  });

  test("refuses other forwarder functions and junk messages", async () => {
    const r = new TestRelayer([LIFEBOAT]);
    expect(((await r.relay(mint([sv.bytes(msg)], "upgrade"), "1.1.1.1").catch((x) => x)) as RelayError).status).toBe(403);
    expect(((await r.relay(mint([sv.bytes(new Uint8Array(10))]), "1.1.1.1").catch((x) => x)) as RelayError).status).toBe(400);
    expect(r.sent).toEqual([]);
  });
});
