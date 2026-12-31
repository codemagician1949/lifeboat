/**
 * Relayer: sponsors fees for Lifeboat accounts. The client signs the Soroban
 * auth entry for its own contract account (passkey); the relayer is only the
 * transaction source. It never sees or holds a user key, so the worst a
 * compromised relayer can do is refuse to sponsor.
 *
 * Why not a fee-bump: a fee-bump wraps a transaction already signed by a
 * G-account. Lifeboat users are contract (C-) accounts with no G key, so the
 * relayer is the source account, the standard pattern for contract accounts.
 *
 * Policy (default deny): it relays only
 *   - factory.deploy                         (new Lifeboats)
 *   - any function of a Lifeboat account     (Wasm hash checked on-chain)
 *   - a SAC transfer *from* a Lifeboat       (the account's own __check_auth decides)
 *   - any function of a Lifeboat vault       (Wasm hash checked on-chain)
 *   - radar.report for a Lifeboat            (the radar checks veto + ML-DSA sig)
 *   - CCTP forwarder.mint_and_forward        (only if the message forwards to a Lifeboat)
 * with per-account and per-IP rate limits.
 */
import { Address, Keypair, rpc, scValToNative, xdr } from "@stellar/stellar-sdk";
import { CCTP_TESTNET, Chain, contractErrorName, isDepositTo, parseCctpMessage, scval as sv } from "@lifeboat/sdk";

export interface Deployments {
  factory: string;
  vault: string;
  decoy: string;
  account: string;
  priceGuard: string;
  assets: Record<string, string>;
  wasm: Record<string, string>;
  /** Earlier Wasm hashes still in use by accounts/vaults deployed before an upgrade. */
  wasmHistory?: Record<string, string[]>;
  radar?: string;
}

export interface RelayRequest {
  contract: string;
  fn: string;
  args: string[]; // base64 ScVal
  auth: string[]; // base64 SorobanAuthorizationEntry
}

export class RateLimiter {
  private hits = new Map<string, number[]>();
  constructor(private readonly max: number, private readonly windowMs: number) {}
  allow(key: string): boolean {
    const now = Date.now();
    const list = (this.hits.get(key) ?? []).filter((t) => now - t < this.windowMs);
    if (list.length >= this.max) return false;
    list.push(now);
    this.hits.set(key, list);
    return true;
  }
  /** Gives back the most recent hit, for a request that failed on our side. */
  refund(key: string): void {
    this.hits.get(key)?.pop();
  }
}

export class RelayError extends Error {
  constructor(readonly status: number, message: string, readonly detail?: string) {
    super(message);
  }
}

export class Relayer {
  private kinds = new Map<string, "account" | "vault" | "other">();
  private perAccount = new RateLimiter(60, 60 * 60 * 1000);
  private perIp = new RateLimiter(200, 60 * 60 * 1000);
  private faucetIp = new RateLimiter(10, 60 * 60 * 1000);
  private fauceted = new Set<string>();
  private faucetPending = new Set<string>();
  private refilling: Promise<void> | null = null;
  /** Accounts the relayer has seen (deployed or used): the indexer follows them. */
  readonly onAccount = new Set<(id: string) => void>();

  constructor(readonly chain: Chain, readonly key: Keypair, readonly d: Deployments) {}

  publicKey() {
    return this.key.publicKey();
  }

  /** "account" | "vault" by the contract's on-chain Wasm hash (cached). */
  async kind(contract: string): Promise<"account" | "vault" | "other"> {
    const hit = this.kinds.get(contract);
    if (hit) return hit;
    let k: "account" | "vault" | "other" = "other";
    try {
      const e = await this.chain.server.getContractData(contract, xdr.ScVal.scvLedgerKeyContractInstance(), rpc.Durability.Persistent);
      const hash = JSON.stringify(e.val).match(/"executable":\{"wasm":"([0-9a-f]{64})"\}/)?.[1];
      const is = (name: string) => hash === this.d.wasm[name] || (this.d.wasmHistory?.[name] ?? []).includes(hash ?? "");
      if (is("lifeboat_account")) k = "account";
      else if (is("lifeboat_vault")) k = "vault";
    } catch {
      k = "other";
    }
    this.kinds.set(contract, k);
    return k;
  }

  /** Which Lifeboat this call is "for" (for rate limits), or throws if not allowed. */
  private async allowed(r: RelayRequest, args: xdr.ScVal[]): Promise<string> {
    if (r.contract === this.d.factory) {
      if (r.fn !== "deploy") throw new RelayError(403, "only factory.deploy is sponsored");
      return this.d.factory;
    }
    // Scam-radar reports: the radar checks the veto and the guardian's ML-DSA signature.
    if (this.d.radar && r.contract === this.d.radar) {
      // Anonymous reports must be sponsored: a guardian's own Stellar account
      // as the transaction source would say who reported. The contract checks
      // the proof; each nullifier can land once, so it is the rate-limit key.
      if (r.fn === "report_anon" && args[3]) {
        return `anon:${Buffer.from(scValToNative(args[3]) as Buffer).toString("hex")}`;
      }
      if ((r.fn !== "report" && r.fn !== "join") || !args[0]) {
        throw new RelayError(403, "only radar.report, radar.join and radar.report_anon are sponsored");
      }
      const acct = Address.fromScVal(args[0]).toString();
      if ((await this.kind(acct)) !== "account") throw new RelayError(403, "not a Lifeboat account");
      return acct;
    }
    // "Deposit from any chain": minting CCTP USDC into a Lifeboat. Money only
    // comes in; the forwarder checks Circle's attestation.
    if (r.contract === CCTP_TESTNET.stellar.forwarder) {
      if (r.fn !== "mint_and_forward" || !args[0]) throw new RelayError(403, "only forwarder.mint_and_forward is sponsored");
      let to: string | undefined;
      try {
        const m = parseCctpMessage(new Uint8Array(scValToNative(args[0]) as Buffer));
        if (m.forwardTo && isDepositTo(m, m.forwardTo)) to = m.forwardTo;
      } catch {
        throw new RelayError(400, "not a CCTP message");
      }
      if (!to || (await this.kind(to)) !== "account") throw new RelayError(403, "CCTP message does not forward to a Lifeboat");
      return to;
    }
    const k = await this.kind(r.contract);
    if (k === "account" || k === "vault") return r.contract;
    if (Object.values(this.d.assets).includes(r.contract) && r.fn === "transfer" && args[0]) {
      const from = Address.fromScVal(args[0]).toString();
      if ((await this.kind(from)) === "account") return from;
    }
    throw new RelayError(403, "the relayer only sponsors Lifeboat calls");
  }

  async relay(r: RelayRequest, ip: string) {
    if (!r || typeof r.contract !== "string" || typeof r.fn !== "string" || !Array.isArray(r.args) || !Array.isArray(r.auth)) {
      throw new RelayError(400, "bad request");
    }
    if (r.args.length > 16 || r.auth.length > 4) throw new RelayError(400, "too many args");
    let args: xdr.ScVal[], auth: xdr.SorobanAuthorizationEntry[];
    try {
      args = r.args.map((a) => xdr.ScVal.fromXDR(a, "base64"));
      auth = r.auth.map((a) => xdr.SorobanAuthorizationEntry.fromXDR(a, "base64"));
    } catch {
      throw new RelayError(400, "args/auth are not valid XDR");
    }
    // The relayer must never be asked to authorize anything itself: a
    // source-account credential would be signed by the relayer's own key.
    if (auth.some((a) => a.credentials.type === "sorobanCredentialsSourceAccount")) {
      throw new RelayError(400, "source-account auth is never sponsored; sign with the account's own credentials");
    }
    const subject = await this.allowed(r, args);
    if (!this.perIp.allow(ip)) throw new RelayError(429, "rate limit (ip)");
    if (!this.perAccount.allow(subject)) throw new RelayError(429, "rate limit (account)");
    try {
      const res = await this.chain.invokeSigned(this.key, r.contract, r.fn, args, auth);
      if (r.contract === this.d.factory && typeof res.returnValue === "string") {
        this.kinds.set(res.returnValue, "account");
        for (const f of this.onAccount) f(res.returnValue);
      } else if ((await this.kind(r.contract)) === "account") for (const f of this.onAccount) f(r.contract);
      const rv = res.returnValue;
      return {
        // The Lifeboat this call created, if it was a factory deploy.
        account: r.contract === this.d.factory && typeof rv === "string" ? rv : undefined,
        hash: res.hash,
        ledger: res.ledger,
        instructions: res.instructions,
        fee: res.fee,
        returnXdr: rv === undefined ? undefined : nativeXdr(rv),
      };
    } catch (e) {
      const err = e as { message: string; detail?: string };
      throw new RelayError(422, contractErrorName(e) ?? err.message, err.detail);
    }
  }

  /**
   * Deploys a user's vault (the Lifeboat vault Wasm, with the user's own
   * config: owner passkey + offline recovery key). The relayer gains no
   * authority over it; it only pays the fee.
   */
  async deployVault(configXdr: string, ip: string) {
    if (!this.faucetIp.allow(`vault:${ip}`)) throw new RelayError(429, "rate limit (vault)");
    let cfg: xdr.ScVal;
    try {
      cfg = xdr.ScVal.fromXDR(configXdr, "base64");
    } catch {
      throw new RelayError(400, "config is not valid XDR");
    }
    try {
      const r = await this.chain.deploy(this.key, Buffer.from(this.d.wasm.lifeboat_vault!, "hex"), [cfg]);
      this.kinds.set(r.id, "vault");
      return { id: r.id, hash: r.hash };
    } catch (e) {
      throw new RelayError(422, contractErrorName(e) ?? (e as Error).message);
    }
  }

  /**
   * Practice mode only (testnet): top up a freshly deployed Lifeboat once,
   * so judges and new users can try every flow with fake money.
   */
  async faucet(account: string, ip: string, requested = 250n) {
    const amountXlm = requested < 10n ? 10n : requested > 250n ? 250n : requested;
    if (!this.chain.passphrase.startsWith("Test SDF")) throw new RelayError(403, "faucet is testnet-only");
    if ((await this.kind(account)) !== "account") throw new RelayError(403, "not a Lifeboat account");
    if (this.fauceted.has(account)) throw new RelayError(429, "already topped up");
    if (this.faucetPending.has(account)) throw new RelayError(429, "top-up already in progress");
    if (!this.faucetIp.allow(ip)) throw new RelayError(429, "rate limit (faucet)");
    // Marked as topped up only once the payment lands, so a failed payout can be retried.
    this.faucetPending.add(account);
    try {
      const XLM = this.d.assets.XLM!;
      const units = amountXlm * 10_000_000n;
      if ((await this.sponsorBalance()) < units + 100n * 10_000_000n) await this.refill();
      if ((await this.sponsorBalance()) < units) throw new RelayError(503, "practice money is being refilled; try again in a minute");
      const r = await this.chain.invoke(this.key, XLM, "transfer", [sv.addr(this.key.publicKey()), sv.addr(account), sv.i128(units)]);
      this.fauceted.add(account);
      for (const f of this.onAccount) f(account);
      return { hash: r.hash, amount: amountXlm.toString() };
    } catch (e) {
      this.faucetIp.refund(ip);
      throw e;
    } finally {
      this.faucetPending.delete(account);
    }
  }

  private async sponsorBalance(): Promise<bigint> {
    const XLM = this.d.assets.XLM!;
    return BigInt((await this.chain.read(this.key.publicKey(), XLM, "balance", [sv.addr(this.key.publicKey())])) as bigint);
  }

  /** One friendbot refill at a time: a fresh account gets 10,000 test XLM and sends 9,900 to the sponsor. */
  private refill(): Promise<void> {
    this.refilling ??= (async () => {
      const XLM = this.d.assets.XLM!;
      const helper = Keypair.random();
      await this.chain.fund(helper.publicKey());
      await this.chain.invoke(helper, XLM, "transfer", [sv.addr(helper.publicKey()), sv.addr(this.key.publicKey()), sv.i128(9_900n * 10_000_000n)]);
    })().finally(() => {
      this.refilling = null;
    });
    return this.refilling;
  }

  /** Keeps the sponsor funded on testnet: friendbot tops up a fresh account and merges it in. */
  async ensureFunded(minXlm = 2_000n) {
    if (!this.chain.passphrase.startsWith("Test SDF")) return;
    await this.chain.fund(this.key.publicKey());
    if ((await this.sponsorBalance()) >= minXlm * 10_000_000n) return;
    await this.refill();
  }
}

/** Encodes a native return value (address string, bigint id, ...) back to ScVal XDR. */
function nativeXdr(v: unknown): string {
  let val: xdr.ScVal;
  if (typeof v === "string" && /^[CG][A-Z2-7]{55}$/.test(v)) val = sv.addr(v);
  else if (typeof v === "bigint") val = sv.u64(v);
  else if (typeof v === "boolean") val = sv.bool(v);
  else val = xdr.ScVal.scvVoid();
  return val.toXDR("base64");
}
