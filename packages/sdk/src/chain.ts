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
export type AccountSigner = { account: string; sign: (payload: Uint8Array) => xdr.ScVal };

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
      const r = await fetch(`${TESTNET.friendbot}?addr=${publicKey}`);
      if (!r.ok) throw new Error(`friendbot failed: ${r.status}`);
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

  async invoke(
    source: Keypair,
    contract: string,
    fn: string,
    args: xdr.ScVal[],
    signers: AccountSigner[] = [],
  ): Promise<InvokeResult> {
    const op = (auth?: xdr.SorobanAuthorizationEntry[]) =>
      Operation.invokeContractFunction({ contract, function: fn, args, ...(auth ? { auth } : {}) });
    return this.submitOp(source, op, signers, fn);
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
  async simulateWithAuth(source: Keypair, contract: string, fn: string, args: xdr.ScVal[], signers: AccountSigner[] = []) {
    const op = (auth?: xdr.SorobanAuthorizationEntry[]) =>
      Operation.invokeContractFunction({ contract, function: fn, args, ...(auth ? { auth } : {}) });
    const { sim } = await this.prepare(source, op, signers, fn);
    return sim.result?.retval ? scValToNative(sim.result.retval) : undefined;
  }

  private async prepare(
    source: Keypair,
    op: (auth?: xdr.SorobanAuthorizationEntry[]) => xdr.Operation,
    signers: AccountSigner[],
    label: string,
  ) {
    let account = await this.server.getAccount(source.publicKey());
    let tx = this.build(account, op());
    let sim = await this.server.simulateTransaction(tx);
    if (rpc.Api.isSimulationError(sim)) {
      throw new ContractError(`${label} failed in simulation`, [sim.error, ...contractErrorsIn(sim.events)].join(" | "));
    }

    const entries = sim.result?.auth ?? [];
    const needsCustom = entries.some((e) => e.credentials.type !== "sorobanCredentialsSourceAccount");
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
              async (_preimage, payload) => ({ signatureScVal: s.sign(payload), address: s.account }),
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
      account = await this.server.getAccount(source.publicKey());
      tx = this.build(account, op(signed));
      sim = await this.server.simulateTransaction(tx);
      if (rpc.Api.isSimulationError(sim)) {
        const codes = contractErrorsIn(sim.events);
        throw new ContractError(`${label} failed in simulation (with auth)`, [sim.error, ...codes].join(" | "));
      }
    }

    return { tx, sim };
  }

  private async submitOp(
    source: Keypair,
    op: (auth?: xdr.SorobanAuthorizationEntry[]) => xdr.Operation,
    signers: AccountSigner[],
    label: string,
  ): Promise<InvokeResult> {
    const { tx, sim } = await this.prepare(source, op, signers, label);
    const ready = rpc.assembleTransaction(tx, sim).build();
    ready.sign(source);
    const sent = await this.server.sendTransaction(ready);
    if (sent.status === "ERROR") throw new ContractError(`${label} rejected`, JSON.stringify(sent.errorResult?.toXDR("base64")));
    for (let i = 0; i < 60; i++) {
      const got = await this.server.getTransaction(sent.hash);
      if (got.status === rpc.Api.GetTransactionStatus.SUCCESS) {
        return {
          hash: sent.hash,
          returnValue: got.returnValue ? scValToNative(got.returnValue) : undefined,
          ledger: got.ledger,
          instructions: Number(sim.transactionData.build().resources.instructions),
          fee: ready.fee,
        };
      }
      if (got.status === rpc.Api.GetTransactionStatus.FAILED) {
        throw new ContractError(`${label} failed on-chain (${sent.hash})`, got.resultXdr?.toXDR("base64"));
      }
      await Bun.sleep(1000);
    }
    throw new Error(`${label}: timed out waiting for ${sent.hash}`);
  }
}
