import { beforeEach, expect, test } from "bun:test";

// A minimal localStorage for bun.
const store = new Map<string, string>();
(globalThis as any).localStorage = {
  getItem: (k: string) => store.get(k) ?? null,
  setItem: (k: string, v: string) => void store.set(k, v),
  removeItem: (k: string) => void store.delete(k),
};
const { drive, readFreeze, writeFreeze } = await import("../src/lib/duress-core.ts");

const ACCT = "C" + "A".repeat(55);
beforeEach(() => store.clear());

function chain(opts: { failFirst?: number; offlineRounds?: number; lostReply?: boolean } = {}) {
  let frozen = false;
  let calls = 0;
  let offline = opts.offlineRounds ?? 0;
  return {
    get calls() { return calls; },
    deps: {
      isFrozen: async () => frozen,
      freeze: async () => {
        calls++;
        if (calls <= (opts.failFirst ?? 0)) throw new Error("network down");
        frozen = true;
        if (opts.lostReply && calls === (opts.failFirst ?? 0) + 1) throw new Error("timeout after submit");
        return { hash: "h".repeat(64) };
      },
      sleep: async () => {},
      online: () => (offline-- > 0 ? false : true),
    },
  };
}

test("a request is saved before anything is sent, and only an on-chain freeze confirms it", async () => {
  writeFreeze({ account: ACCT, state: "requested", attempts: 0, at: 1 });
  expect(readFreeze()!.state).toBe("requested");
  const c = chain();
  const r = await drive(c.deps);
  expect(r.state).toBe("confirmed");
  expect(readFreeze()!.state).toBe("confirmed");
  expect(c.calls).toBe(1);
});

test("failures are recorded and retried until the freeze lands", async () => {
  writeFreeze({ account: ACCT, state: "requested", attempts: 0, at: 1 });
  const c = chain({ failFirst: 3 });
  const partial = await drive(c.deps, 2);
  expect(partial.state).toBe("failed");
  expect(readFreeze()!.error).toContain("network down");
  const r = await drive(c.deps); // e.g. the app was reopened
  expect(r.state).toBe("confirmed");
  expect(c.calls).toBe(4);
});

test("offline rounds don't count as attempts", async () => {
  writeFreeze({ account: ACCT, state: "requested", attempts: 0, at: 1 });
  const c = chain({ offlineRounds: 3 });
  const r = await drive(c.deps);
  expect(r.state).toBe("confirmed");
  expect(r.attempts).toBe(1);
});

test("a freeze that landed but lost its reply is confirmed from the chain, not sent twice", async () => {
  writeFreeze({ account: ACCT, state: "requested", attempts: 0, at: 1 });
  const c = chain({ lostReply: true });
  const r = await drive(c.deps);
  expect(r.state).toBe("confirmed");
  expect(c.calls).toBe(1);
});
