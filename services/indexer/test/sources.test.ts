import { describe, expect, test } from "bun:test";
import { Indexer } from "../src/index.ts";

// The stats split must never count our own activity as outside use.
describe("who made each Lifeboat", () => {
  const ix = () => new Indexer({} as never, ":memory:");
  const A = (n: number) => `C${String(n).padStart(55, "A")}`;

  test("only web-app visitors count as outside; scripts, team runs and unlabelled rows are ours", () => {
    const i = ix();
    i.track(A(1), "account"); // e.g. a demo account or a pre-label row
    i.setSource(A(2), "visitor");
    i.setSource(A(3), "team");
    i.setSource(A(4), "script");
    i.track(A(5), "vault"); // not a Lifeboat account
    const s = i.stats();
    expect(s.accounts).toBe(4);
    expect(s.createdBy.outside).toBe(1);
    expect(s.createdBy.ours).toBe(3);
    expect(s.createdBy.since).toMatch(/^\d{4}-\d{2}-\d{2}T/);
  });

  test("the first label sticks: a later 'visitor' can't relabel one of ours", () => {
    const i = ix();
    i.setSource(A(1), "team");
    i.setSource(A(1), "visitor");
    expect(i.stats().createdBy).toMatchObject({ outside: 0, ours: 1 });
  });
});
