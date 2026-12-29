/**
 * The silent duress freeze, made durable.
 *
 * Typing the duress PIN must freeze the real Lifeboat even if the phone is
 * offline at that moment, the relayer is slow, or the app is closed right
 * after. So the request is written to localStorage first and then driven to
 * a confirmed state:
 *
 *   requested -> submitted (tx sent) -> confirmed (the chain says frozen)
 *                       \-> failed (will retry)
 *
 * It retries with backoff while the page is open, again when the phone comes
 * back online, and again every time the app starts, until the chain itself
 * reports `frozen`. Only an on-chain `frozen` counts as done. Nothing here is
 * ever shown in the decoy UI.
 */

export type FreezeState = "requested" | "submitted" | "confirmed" | "failed";
export interface PendingFreeze {
  account: string;
  state: FreezeState;
  attempts: number;
  at: number;
  hash?: string;
  error?: string;
}

// Neutral key name: nothing in storage says "duress".
const KEY = "lifeboat.sync.f";
const BACKOFF_MS = [0, 2_000, 5_000, 10_000, 20_000, 30_000];

export const readFreeze = (): PendingFreeze | null => {
  try {
    return JSON.parse(localStorage.getItem(KEY) ?? "null");
  } catch {
    return null;
  }
};
export const writeFreeze = (p: PendingFreeze) => localStorage.setItem(KEY, JSON.stringify(p));

/** Dependencies, injectable for tests. */
export interface FreezeDeps {
  isFrozen: (account: string) => Promise<boolean>;
  freeze: (account: string) => Promise<{ hash: string }>;
  sleep: (ms: number) => Promise<void>;
  online: () => boolean;
}

/** Drives the stored request until the chain confirms the freeze (or `maxRounds` runs out). */
export async function drive(deps: FreezeDeps, maxRounds = Infinity): Promise<PendingFreeze> {
  let p = readFreeze();
  for (let round = 0; p && p.state !== "confirmed" && round < maxRounds; round++) {
    await deps.sleep(BACKOFF_MS[Math.min(p.attempts, BACKOFF_MS.length - 1)]!);
    if (!deps.online()) continue;
    try {
      // Check first: an earlier attempt may have landed after we lost the reply.
      if (await deps.isFrozen(p.account)) {
        p = { ...p, state: "confirmed", at: Date.now(), error: undefined };
        writeFreeze(p);
        break;
      }
      p = { ...p, attempts: p.attempts + 1, at: Date.now() };
      const r = await deps.freeze(p.account);
      p = { ...p, state: "submitted", hash: r.hash, error: undefined };
      writeFreeze(p);
      if (await deps.isFrozen(p.account)) {
        p = { ...p, state: "confirmed", at: Date.now() };
        writeFreeze(p);
      }
    } catch (e) {
      p = { ...p, state: "failed", error: String((e as Error)?.message ?? e).slice(0, 200) };
      writeFreeze(p);
    }
  }
  return p ?? { account: "", state: "confirmed", attempts: 0, at: Date.now() };
}

