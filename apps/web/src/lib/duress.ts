/**
 * The silent duress freeze, wired to the wallet. The state machine and its
 * retry loop live in `duress-core.ts` (tested in apps/web/test).
 */
import { freezeKey, client, type Wallet } from "./lifeboat";
import { drive, readFreeze, writeFreeze, type FreezeDeps, type PendingFreeze } from "./duress-core";

let running: Promise<PendingFreeze> | null = null;

function walletDeps(wallet: Wallet): FreezeDeps {
  return {
    isFrozen: async (a) => (await (await client(a)).status()).frozen,
    freeze: async (a) => (await client(a)).freezeWithKey(freezeKey(wallet)),
    sleep: (ms) => new Promise((r) => setTimeout(r, ms)),
    online: () => (typeof navigator === "undefined" ? true : navigator.onLine !== false),
  };
}

function kick(wallet: Wallet) {
  if (!running) running = drive(walletDeps(wallet)).finally(() => (running = null));
}

/** Duress PIN typed: record the request first, then try to freeze. */
export function requestDuressFreeze(wallet: Wallet) {
  const cur = readFreeze();
  if (!cur || cur.state === "confirmed" || cur.account !== wallet.account) {
    writeFreeze({ account: wallet.account, state: "requested", attempts: 0, at: Date.now() });
  }
  kick(wallet);
}

/** App start and back-online: finish a freeze that hasn't been confirmed. */
export function resumeDuressFreeze(wallet: Wallet) {
  const cur = readFreeze();
  if (cur && cur.state !== "confirmed" && cur.account === wallet.account && wallet.freezeSeed) kick(wallet);
}
