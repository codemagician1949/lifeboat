import { describe, expect, test } from "bun:test";
import {
  CCTP_TESTNET,
  contractBytes32,
  depositForBurnWithHookData,
  erc20ApproveData,
  forwardHookData,
  isDepositTo,
  parseCctpMessage,
  waitForAttestation,
} from "../src/cctp.ts";
import fx from "./fixtures/cctp.json";

const RECIPIENT = "CDQG2L4XOFILIFCJG6PJE6B23PR2XADLN6TSTBFOFGOFIFTRQZN246U3";

describe("CCTP deposit from any chain", () => {
  test("parses a real CCTP V2 message minted on Stellar testnet", () => {
    const m = parseCctpMessage(fx.message);
    expect(m.version).toBe(1);
    expect(m.sourceDomain).toBe(5); // Solana devnet
    expect(m.destinationDomain).toBe(27); // Stellar
    expect(m.amount).toBe(100_000n); // 0.1 USDC (6 dp) => 1_000_000 on Stellar (7 dp), as minted
    expect(m.mintRecipient).toBe(contractBytes32(CCTP_TESTNET.stellar.forwarder));
    expect(m.forwardTo).toBe(RECIPIENT);
    expect(isDepositTo(m, RECIPIENT)).toBe(true);
    expect(isDepositTo(m, "CBR3O3IEFWAPH3E6BSC327LULL5K2NAEZTJ7CONUEXEL2DGKMRCLWI3X")).toBe(false);
  });

  test("our hookData is the same prefix the forwarder accepted on-chain", () => {
    const hook = forwardHookData(RECIPIENT).slice(2);
    expect(fx.message.slice(376 * 2, 376 * 2 + hook.length)).toBe(hook);
  });

  test("depositForBurnWithHook calldata matches an independent ABI encoder", () => {
    const data = depositForBurnWithHookData({
      amount: 1_000_000n,
      recipient: RECIPIENT,
      source: CCTP_TESTNET.sources.baseSepolia,
      maxFee: 500n,
      minFinality: 1000,
    });
    expect(data).toBe(fx.calldata);
    expect(data.slice(0, 10)).toBe("0x779b432d"); // selector seen on Base Sepolia TokenMessengerV2
  });

  test("rejects bad inputs", () => {
    expect(() => forwardHookData("0xabc")).toThrow();
    expect(() => parseCctpMessage("00")).toThrow();
    expect(() => erc20ApproveData("not-an-address", 1n)).toThrow();
    expect(erc20ApproveData(CCTP_TESTNET.sources.baseSepolia.tokenMessenger, 5n).slice(0, 10)).toBe("0x095ea7b3");
  });

  test("waits for Circle's attestation", async () => {
    let calls = 0;
    const fake = (async () => {
      calls++;
      const status = calls < 3 ? "pending_confirmations" : "complete";
      return new Response(JSON.stringify({ messages: [{ message: "0x01", attestation: calls < 3 ? "PENDING" : "0x02", status }] }));
    }) as unknown as typeof fetch;
    const m = await waitForAttestation(6, "0xabc", { every: 1, fetch: fake });
    expect(m.attestation).toBe("0x02");
    expect(calls).toBe(3);
  });
});
