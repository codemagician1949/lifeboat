import { describe, expect, test } from "bun:test";
import { Address, Keypair, StrKey, xdr } from "@stellar/stellar-sdk";
import { demoExpectations, judgeOps } from "../src/proof.ts";

const cid = () => StrKey.encodeContract(Keypair.random().rawPublicKey());
const g = () => Keypair.random().publicKey();
const who = { account: cid(), factory: cid(), decoy: cid(), vault: cid() };
const people = { bob: g(), landlord: g(), robber: g() };
const demo = { account: who.account, vault: who.vault, decoy: who.decoy, ranAt: "", scenes: [] };

const op = (contract: string, fn: string, moves: { from: string; to: string; amount?: string }[] = [], ok = true) => [
  {
    type: "invoke_host_function",
    transaction_successful: ok,
    parameters: [
      { type: "Address", value: Address.fromString(contract).toScVal().toXDR("base64") },
      { type: "Sym", value: xdr.ScVal.scvSymbol(fn).toXDR("base64") },
    ],
    asset_balance_changes: moves.map((m) => ({ type: "transfer", asset_type: "native", amount: m.amount ?? "10.0", ...m })),
  },
];

describe("proof: judging demo transactions", () => {
  const rescue = demoExpectations(demo, people).find((e) => /rescues everything/.test(e.match.source))!.expect;
  const veto = demoExpectations(demo, people).find((e) => /ML-DSA/.test(e.match.source))!.expect;
  const early = demoExpectations(demo, people).find((e) => /early/.test(e.match.source))!.expect;

  test("an honest rescue passes", () => {
    const v = judgeOps(op(who.account, "rescue", [{ from: who.account, to: who.vault, amount: "1257.0" }]), rescue, who, 0.1);
    expect(v.ok).toBe(true);
    expect(v.why).toContain("≈$125.70");
  });
  test("a rescue that pays anyone but the vault fails", () => {
    const v = judgeOps(op(who.account, "rescue", [{ from: who.account, to: who.vault }, { from: who.account, to: people.robber }]), rescue, who);
    expect(v).toMatchObject({ ok: false });
    expect(v.why).toContain("money went to");
  });
  test("a rescue on another contract fails", () => {
    expect(judgeOps(op(cid(), "rescue", [{ from: who.account, to: who.vault }]), rescue, who).ok).toBe(false);
  });
  test("a veto that moved money fails", () => {
    expect(judgeOps(op(who.account, "veto"), veto, who).ok).toBe(true);
    expect(judgeOps(op(who.account, "veto", [{ from: who.account, to: people.robber }]), veto, who).ok).toBe(false);
  });
  test("the wrong function fails", () => {
    expect(judgeOps(op(who.account, "execute"), veto, who).why).toContain("called execute");
  });
  test("a failed transaction fails", () => {
    expect(judgeOps(op(who.account, "veto", [], false), veto, who).why).toBe("transaction failed");
  });
  test("early release must pay the landlord", () => {
    expect(judgeOps(op(who.account, "guardian_approve", [{ from: who.account, to: people.landlord }]), early, who).ok).toBe(true);
    expect(judgeOps(op(who.account, "guardian_approve", [{ from: who.account, to: people.robber }]), early, who).ok).toBe(false);
  });
  test("no contract call at all fails", () => {
    expect(judgeOps([{ type: "payment", transaction_successful: true }], veto, who).ok).toBe(false);
  });
  test("nine demo claims are checked", () => {
    expect(demoExpectations(demo, people)).toHaveLength(9);
  });
});
