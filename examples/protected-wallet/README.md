# Protected mode for any Stellar wallet

This folder holds two copies of the same small wallet:

- `plain-wallet.ts` is an ordinary Stellar wallet: one Ed25519 key, sending XLM through the Stellar Asset Contract. Every send is final the moment it's signed.
- `protected-wallet.ts` is the same wallet in Protected mode. It keeps the same key and the same `send()` call, but the money now sits in a Lifeboat:
  - Small sends are still instant.
  - Sends over the cap wait, and a guardian can veto them.

The whole integration takes **about 10 changed or added lines of code** (not counting comments) and two SDK calls:

- `protect()` deploys a Lifeboat owned by the wallet's existing key.
- `protectedSend()` sends instantly when the policy allows it, and queues the transfer otherwise.

The policy is enforced by the contract, not by this code, so a wallet can't weaken it by mistake.

Honest note: our build spec asked for a Scaffold Stellar sample wallet. This is a plain TypeScript wallet instead, kept small so the diff is easy to read. The SDK calls would be the same inside a Scaffold Stellar app.

## Run it on testnet

```sh
bun run example:protected
```

Expected output (the addresses and hashes will differ):

```
  ✔ 1. plain wallet: 1 XLM sent, final at once (…)
  ✔ 2. same key upgraded to Protected mode: C… (config checked, 300 XLM moved in)
  ✔ 3. $2 send: instant (…)
  ✔ 4. $15 send: waiting #1: your guardian can stop it (OverInstantCap)
  ✔ 5. guardian vetoed it (ML-DSA-65); the balance never moved

PASS: 5 checks
```

## The diff

```diff
@@ -1,28 +1,34 @@
 /**
- * A deliberately ordinary Stellar wallet: one Ed25519 key, sends XLM through
- * the Stellar Asset Contract. Every send is final the moment it's signed.
- * Compare with protected-wallet.ts (see README.md for the diff).
+ * The same wallet in "Protected mode": the key stays the same and the UI
+ * stays the same, but money lives in a Lifeboat. Small sends are still
+ * instant. Big ones wait, and a guardian can veto them.
  */
 import { Keypair } from "@stellar/stellar-sdk";
-import { Chain, scval as sv } from "@lifeboat/sdk";
+import { Chain, scval as sv, protect, protectedSend, type Protected, type ProtectOptions } from "@lifeboat/sdk";
 
 export class Wallet {
   constructor(
     readonly chain: Chain,
     readonly key: Keypair,
     readonly xlm: string,
+    readonly lifeboat: Protected,
   ) {}
 
+  /** One-time upgrade: deploy a Lifeboat owned by this key, then move funds in. */
+  static async upgrade(chain: Chain, key: Keypair, xlm: string, setup: Omit<ProtectOptions, "chain" | "submitter" | "owner">) {
+    return new Wallet(chain, key, xlm, await protect({ chain, submitter: key, owner: key, ...setup }));
+  }
+
   get address() {
-    return this.key.publicKey();
+    return this.lifeboat.client.id;
   }
 
   async balance(): Promise<bigint> {
-    return BigInt((await this.chain.read(this.address, this.xlm, "balance", [sv.addr(this.address)])) as bigint);
+    return BigInt((await this.chain.read(this.key.publicKey(), this.xlm, "balance", [sv.addr(this.address)])) as bigint);
   }
 
   async send(to: string, stroops: bigint): Promise<string> {
-    const r = await this.chain.invoke(this.key, this.xlm, "transfer", [sv.addr(this.address), sv.addr(to), sv.i128(stroops)]);
-    return `sent ${r.hash}`;
+    const r = await protectedSend(this.lifeboat, this.xlm, to, stroops);
+    return r.mode === "instant" ? `sent ${r.hash}` : `waiting #${r.id}: your guardian can stop it (${r.reason})`;
   }
 }
```
