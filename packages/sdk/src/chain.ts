/**
 * Minimal Soroban RPC helper: simulate, sign custom-account auth, submit.
 *
 * Signing a Lifeboat (custom account) auth entry needs two simulations:
 * the first, in recording mode, finds the auth entries but does not run
 * `__check_auth`; after signing, a second simulation runs `__check_auth`
 * for real, so its storage reads (config, buckets, price guard, oracle)
 * land in the footprint and its cost in the fee.
 */
import {
  Address,
  Keypair,
  authorizeEntry,
  Operation,
  TransactionBuilder,
  rpc,
  scValToNative,
  xdr,
  type Transaction,
} from "@stellar/stellar-sdk";

export const TESTNET = {
  rpcUrl: "https://soroban-testnet.stellar.org",
  passphrase: "Test SDF Network ; September 2015",
  friendbot: "https://friendbot.stellar.org",
};

/** Signs the auth payload for `account`; returns the `signature` ScVal. */
export type AccountSigner = { account: string; sign: (payload: Uint8Array) => xdr.ScVal | Promise<xdr.ScVal> };

/**
 * A remote fee payer (services/relayer). The client signs only the Soroban
 * auth entries for its own account; the relayer is the transaction source,
 * pays the fee and never sees a user key.
 */
export class Relay {
  /**
   * `source` labels Lifeboats this client creates, for the public stats: the web app sends
   * "visitor" (or "team" on our own devices and test runs). Scripts send nothing, and
   * unlabelled Lifeboats count as ours, so outside use is never overstated.
   */
  constructor(readonly url: string, private readonly pk: string, readonly source?: "visitor" | "team") {}
  static async connect(url: string): Promise<Relay> {
    const r = await fetch(`${url}/relay/info`);
    if (!r.ok) throw new Error(`relayer unavailable: ${r.status}`);
    return new Relay(url, ((await r.json()) as { publicKey: string }).publicKey);
  }
  publicKey() {
    return this.pk;
  }
  async submit(contract: string, fn: string, args: xdr.ScVal[], auth: xdr.SorobanAuthorizationEntry[]): Promise<InvokeResult> {
    const r = await fetch(`${this.url}/relay`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ contract, fn, args: args.map((a) => a.toXDR("base64")), auth: auth.map((a) => a.toXDR("base64")), ...(this.source ? { source: this.source } : {}) }),
    });
    const body = (await r.json()) as InvokeResult & { error?: string; detail?: string; returnXdr?: string };
    if (!r.ok) throw new ContractError(body.error ?? `relay failed: ${r.status}`, body.detail);
    return { ...body, returnValue: body.returnXdr ? scValToNative(xdr.ScVal.fromXDR(body.returnXdr, "base64")) : undefined };
  }
}

/** Who pays and submits: a local key (scripts, CLI) or a relayer (apps). */
export type Source = Keypair | Relay;

export interface InvokeResult {
  hash: string;
  returnValue?: unknown;
  ledger: number;
  /** CPU instructions declared from the (enforcing-mode) simulation. */
  instructions: number;
  /** Max fee offered, in stroops (resource fee from simulation + inclusion fee). */
  fee: string;
}

export class ContractError extends Error {
  constructor(message: string, readonly detail?: string) {
    super(message);
  }
}


/** Contract error codes found in diagnostic events (a failed `__check_auth` surfaces only as Error(Auth, InvalidAction)). */
export function contractErrorsIn(events: unknown[] | undefined): string[] {
  const text = JSON.stringify(events ?? [], (_k, v) => (typeof v === "bigint" ? v.toString() : v));
  return [...new Set([...text.matchAll(/"error":\{"contract":(\d+)\}/g)].map((m) => `Error(Contract, #${m[1]})`))];
}

/** The network refused a submission in a way that a rebuild with a fresh sequence number can fix. */
export class RetryableSendError extends Error {}

// One queue per signing account, shared by every Chain in this process: two transactions from the
// same account built at once get the same sequence number, and the network refuses the second.
const queues = new Map<string, Promise<unknown>>();
export function serialBySource<T>(source: string, f: () => Promise<T>): Promise<T> {
  const prev = queues.get(source) ?? Promise.resolve();
  const run = prev.then(f, f);
  const tail = run.then(
    () => undefined,
    () => undefined,
  );
  queues.set(source, tail);
  void tail.then(() => {
    if (queues.get(source) === tail) queues.delete(source);
  });
  return run;
}

/** The result code of a refused transaction ("tx_bad_seq" in stellar-sdk 17, "txBadSeq" in older XDR). */
function resultCode(r: unknown): string | undefined {
  const res = (r as { result?: unknown } | undefined)?.result;
  if (typeof res === "function") return (res.call(r) as { switch(): { name: string } }).switch().name;
  return (res as { type?: string } | undefined)?.type;
}

export class Chain {
  readonly server: rpc.Server;
  constructor(readonly rpcUrl = TESTNET.rpcUrl, readonly passphrase = TESTNET.passphrase) {
    this.server = new rpc.Server(rpcUrl);
  }

  async fund(publicKey: string): Promise<void> {
    try {
      await this.server.getAccount(publicKey);
      return;
    } catch {
      // Friendbot sometimes drops the connection or rate-limits: retry a few times.
      let last = "";
      for (let i = 0; i < 4; i++) {
        if (i) await new Promise((res) => setTimeout(res, 1500 * i));
        try {
          const r = await fetch(`${TESTNET.friendbot}?addr=${publicKey}`);
          if (r.ok) return;
          last = `HTTP ${r.status}`;
        } catch (e) {
          last = String((e as Error).message ?? e);
        }
        if (await this.server.getAccount(publicKey).then(() => true, () => false)) return;
      }
      throw new Error(`friendbot failed after 4 tries: ${last}`);
    }
  }

  async latestLedger(): Promise<number> {
    return (await this.server.getLatestLedger()).sequence;
  }

  /** Read-only call (simulation only). */
  async read(source: string, contract: string, fn: string, args: xdr.ScVal[] = []): Promise<unknown> {
    const account = await this.server.getAccount(source);
    const tx = this.build(account, Operation.invokeContractFunction({ contract, function: fn, args }));
    const sim = await this.server.simulateTransaction(tx);
    if (rpc.Api.isSimulationError(sim)) throw new ContractError(`${fn} failed in simulation`, sim.error);
    const rv = sim.result?.retval;
    return rv ? scValToNative(rv) : undefined;
  }

  async invoke(source: Source, contract: string, fn: string, args: xdr.ScVal[], signers: AccountSigner[] = []): Promise<InvokeResult> {
    const op = (auth?: xdr.SorobanAuthorizationEntry[]) =>
      Operation.invokeContractFunction({ contract, function: fn, args, ...(auth ? { auth } : {}) });
    if (source instanceof Relay) {
      const { auth } = await this.prepare(source.publicKey(), op, signers, fn);
      return source.submit(contract, fn, args, auth);
    }
    return this.submitOp(source, op, signers, fn);
  }

  /** Relayer side: submit a call whose auth entries the client already signed. */
  async invokeSigned(source: Keypair, contract: string, fn: string, args: xdr.ScVal[], auth: xdr.SorobanAuthorizationEntry[]) {
    const op = () => Operation.invokeContractFunction({ contract, function: fn, args, auth });
    return this.submitOp(source, op, [], fn, true);
  }

  async uploadWasm(source: Keypair, wasm: Uint8Array): Promise<Uint8Array> {
    const r = await this.submitOp(source, () => Operation.uploadContractWasm({ wasm: Buffer.from(wasm) }), [], "upload");
    return new Uint8Array(r.returnValue as Buffer);
  }

  async deploy(source: Keypair, wasmHash: Uint8Array, constructorArgs: xdr.ScVal[], salt?: Uint8Array): Promise<{ id: string; hash: string }> {
    const op = () =>
      Operation.createCustomContract({
        address: Address.fromString(source.publicKey()),
        wasmHash: Buffer.from(wasmHash),
        constructorArgs,
        ...(salt ? { salt: Buffer.from(salt) } : {}),
      });
    const r = await this.submitOp(source, op, [], "deploy");
    return { id: r.returnValue as string, hash: r.hash };
  }

  private build(account: Awaited<ReturnType<rpc.Server["getAccount"]>>, op: xdr.Operation): Transaction {
    return new TransactionBuilder(account, { fee: "1000000", networkPassphrase: this.passphrase })
      .addOperation(op)
      .setTimeout(120)
      .build();
  }

  /** Simulates `fn` with custom-account auth signed by `signers`; throws on any failure. Nothing is submitted. */
  async simulateWithAuth(source: Source, contract: string, fn: string, args: xdr.ScVal[], signers: AccountSigner[] = []) {
    const op = (auth?: xdr.SorobanAuthorizationEntry[]) =>
      Operation.invokeContractFunction({ contract, function: fn, args, ...(auth ? { auth } : {}) });
    const { sim } = await this.prepare(source.publicKey(), op, signers, fn);
    return sim.result?.retval ? scValToNative(sim.result.retval) : undefined;
  }

  private async prepare(
    source: string,
    op: (auth?: xdr.SorobanAuthorizationEntry[]) => xdr.Operation,
    signers: AccountSigner[],
    label: string,
    presigned = false,
  ) {
    let account = await this.server.getAccount(source);
    let tx = this.build(account, op());
    let sim = await this.server.simulateTransaction(tx);
    if (rpc.Api.isSimulationError(sim)) {
      throw new ContractError(`${label} failed in simulation`, [sim.error, ...contractErrorsIn(sim.events)].join(" | "));
    }

    const entries = sim.result?.auth ?? [];
    let auth: xdr.SorobanAuthorizationEntry[] = entries;
    const needsCustom = !presigned && entries.some((e) => e.credentials.type !== "sorobanCredentialsSourceAccount");
    if (needsCustom) {
      const expiry = sim.latestLedger + 120;
      const signed: xdr.SorobanAuthorizationEntry[] = [];
      for (const e of entries) {
        if (e.credentials.type === "sorobanCredentialsSourceAccount") {
          signed.push(e);
          continue;
        }
        let done: xdr.SorobanAuthorizationEntry | undefined;
        for (const s of signers) {
          try {
            done = await authorizeEntry(
              e,
              async (_preimage, payload) => ({ signatureScVal: await s.sign(payload), address: s.account }),
              expiry,
              this.passphrase,
              s.account,
            );
            break;
          } catch (err) {
            if (!String(err).includes("no credential node")) throw err;
          }
        }
        if (!done) throw new Error("no signer for an auth entry of " + label);
        signed.push(done);
      }
      auth = signed;
      account = await this.server.getAccount(source);
      tx = this.build(account, op(signed));
      sim = await this.server.simulateTransaction(tx);
      if (rpc.Api.isSimulationError(sim)) {
        const codes = contractErrorsIn(sim.events);
        throw new ContractError(`${label} failed in simulation (with auth)`, [sim.error, ...codes].join(" | "));
      }
    }

    return { tx, sim, auth };
  }

  private async submitOp(
    source: Keypair,
    op: (auth?: xdr.SorobanAuthorizationEntry[]) => xdr.Operation,
    signers: AccountSigner[],
    label: string,
    presigned = false,
  ): Promise<InvokeResult> {
    return serialBySource(source.publicKey(), async () => {
      for (let attempt = 0; ; attempt++) {
        const { tx, sim } = await this.prepare(source.publicKey(), op, signers, label, presigned);
        const ready = rpc.assembleTransaction(tx, sim).build();
        ready.sign(source);
        try {
          return await this.send(ready, label, Number(sim.transactionData.build().resources.instructions));
        } catch (e) {
          // Rebuild with a fresh sequence number and resubmit, with backoff.
          if (!(e instanceof RetryableSendError) || attempt >= 4) throw e;
          await new Promise((res) => setTimeout(res, 1000 * 2 ** attempt));
        }
      }
    });
  }

  /** Submit a transaction someone else signed (e.g. a browser wallet) and wait for it. */
  async submitXdr(signedXdr: string, label = "transaction"): Promise<InvokeResult> {
    return this.send(TransactionBuilder.fromXDR(signedXdr, this.passphrase) as Transaction, label, 0);
  }

  private async send(ready: Transaction, label: string, instructions: number): Promise<InvokeResult> {
    const sent = await this.server.sendTransaction(ready);
    if (sent.status === "TRY_AGAIN_LATER") throw new RetryableSendError(`${label}: the network said TRY_AGAIN_LATER (${sent.hash})`);
    if (sent.status === "DUPLICATE") throw new Error(`${label}: the network said DUPLICATE (${sent.hash})`);
    if (sent.status === "ERROR") {
      const code = resultCode(sent.errorResult);
      if (code === "txBadSeq" || code === "tx_bad_seq") throw new RetryableSendError(`${label}: stale sequence number (${sent.hash})`);
      throw new ContractError(`${label} rejected${code ? ` (${code})` : ""}`, JSON.stringify(sent.errorResult?.toXDR("base64")));
    }
    for (let i = 0; i < 60; i++) {
      const got = await this.server.getTransaction(sent.hash);
      if (got.status === rpc.Api.GetTransactionStatus.SUCCESS) {
        return {
          hash: sent.hash,
          returnValue: got.returnValue ? scValToNative(got.returnValue) : undefined,
          ledger: got.ledger,
          instructions,
          fee: ready.fee,
        };
      }
      if (got.status === rpc.Api.GetTransactionStatus.FAILED) {
        throw new ContractError(`${label} failed on-chain (${sent.hash})`, got.resultXdr?.toXDR("base64"));
      }
      await new Promise((r) => setTimeout(r, 1000));
    }
    throw new Error(`${label}: timed out waiting for ${sent.hash}`);
  }
}
