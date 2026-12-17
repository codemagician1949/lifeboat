/**
 * Move an existing Stellar wallet into a Lifeboat.
 *
 * A classic account (G…) can't be protected where it is: its key can always
 * move its funds, and no contract can add a delay or a veto to that. So we
 * move the money instead: one SAC `transfer` per asset, from the old G…
 * account into the Lifeboat (C…). After that the Lifeboat policy guards it.
 *
 * The old account keeps its minimum XLM reserve (plus a little for fees),
 * because Stellar won't let an account drop below it and an account can't be
 * merged into a contract.
 *
 * Signing happens wherever the old key lives: Freighter (or any wallet that
 * signs a transaction XDR), or a key the user types in once. A recovery
 * phrase is turned into the key with SEP-5 (BIP-39 seed, SLIP-10 ed25519,
 * path m/44'/148'/index'). Nothing here stores a key.
 */
import { hmac } from "@noble/hashes/hmac.js";
import { pbkdf2 } from "@noble/hashes/pbkdf2.js";
import { sha512 } from "@noble/hashes/sha2.js";
import { Address, Asset, BASE_FEE, Keypair, Operation, StrKey, TransactionBuilder, nativeToScVal, xdr } from "@stellar/stellar-sdk";
import type { Chain } from "./chain.ts";

const enc = new TextEncoder();
const HARD = 0x80000000;

/** SEP-5: the ed25519 key for account `index` of a BIP-39 recovery phrase. */
export function sep5Keypair(mnemonic: string, index = 0, passphrase = ""): Keypair {
  const words = mnemonic.normalize("NFKD").trim().toLowerCase().split(/\s+/);
  if (![12, 15, 18, 21, 24].includes(words.length)) throw new Error(`a recovery phrase has 12 or 24 words; this one has ${words.length}`);
  const seed = pbkdf2(sha512, enc.encode(words.join(" ")), enc.encode("mnemonic" + passphrase.normalize("NFKD")), { c: 2048, dkLen: 64 });
  let I = hmac(sha512, enc.encode("ed25519 seed"), seed);
  for (const i of [44, 148, index]) {
    const data = new Uint8Array(37);
    data.set(I.slice(0, 32), 1);
    new DataView(data.buffer).setUint32(33, (i | HARD) >>> 0);
    I = hmac(sha512, I.slice(32), data);
  }
  return Keypair.fromRawEd25519Seed(Buffer.from(I.slice(0, 32)));
}

/** A secret key (S…) or a recovery phrase → the wallet's key. */
export function walletKeyFrom(input: string, index = 0): Keypair {
  const s = input.trim();
  if (/^S[A-Z2-7]{55}$/.test(s)) {
    if (!StrKey.isValidEd25519SecretSeed(s)) throw new Error("that secret key has a typo (checksum failed)");
    return Keypair.fromSecret(s);
  }
  if (/^[a-z\s]+$/i.test(s)) return sep5Keypair(s, index);
  throw new Error("paste a secret key (starts with S) or a 12/24-word recovery phrase");
}

export interface SweepAsset {
  code: string;
  /** The asset's Stellar Asset Contract (what the transfer calls). */
  sac: string;
  asset: Asset;
}

export interface SweepLine extends SweepAsset {
  /** What the account holds, in stroops (7 decimals). */
  balance: bigint;
  /** What will move. For XLM: balance minus the reserve and a fee buffer. */
  send: bigint;
  /** Why something stays behind, in plain words. */
  note?: string;
}

const STROOPS = 10_000_000n;
/** Stellar's base reserve is 0.5 XLM per entry; an account needs 2 + subentries. */
const BASE_RESERVE = 5_000_000n;
/** Left for the fees of the sweep transactions themselves (they cost ~0.01 XLM each). */
export const FEE_BUFFER = 1n * STROOPS;

/** The minimum XLM an account must keep, from its ledger entry. */
export function minimumBalance(entry: xdr.AccountEntry): bigint {
  let sponsoring = 0n;
  let sponsored = 0n;
  let sellingLiabilities = 0n;
  if (entry.ext.type === "v1") {
    const v1 = entry.ext.v1;
    sellingLiabilities = BigInt(v1.liabilities.selling);
    if (v1.ext.type === "v2") {
      sponsoring = BigInt(v1.ext.v2.numSponsoring);
      sponsored = BigInt(v1.ext.v2.numSponsored);
    }
  }
  const entries = 2n + BigInt(entry.numSubEntries) + sponsoring - sponsored;
  return entries * BASE_RESERVE + sellingLiabilities;
}

/** Reads the old account and works out what can move. Throws if it doesn't exist. */
export async function planSweep(chain: Chain, from: string, assets: SweepAsset[]): Promise<SweepLine[]> {
  if (!StrKey.isValidEd25519PublicKey(from)) throw new Error("not a Stellar account address (G…)");
  const entry = await chain.server.getAccountEntry(from).catch(() => {
    throw new Error("that account doesn't exist on this network yet (it has never been funded)");
  });
  const lines: SweepLine[] = [];
  for (const a of assets) {
    if (a.asset.isNative()) {
      const balance = BigInt(entry.balance);
      const keep = minimumBalance(entry) + FEE_BUFFER;
      const send = balance > keep ? balance - keep : 0n;
      lines.push({ ...a, balance, send, note: `${fmt(keep)} XLM stays: Stellar's minimum for the old account, plus fees` });
      continue;
    }
    try {
      const tl = await chain.server.getTrustline(from, a.asset);
      const balance = BigInt(tl.balance);
      const selling = tl.ext.type === "v1" ? BigInt(tl.ext.v1.liabilities.selling) : 0n;
      const send = balance > selling ? balance - selling : 0n;
      lines.push({ ...a, balance, send, note: selling > 0n ? `${fmt(selling)} ${a.code} is locked in an open order` : undefined });
    } catch {
      lines.push({ ...a, balance: 0n, send: 0n, note: `no ${a.code} on this account` });
    }
  }
  return lines;
}

/** One ready-to-sign transaction (base64 XDR): `from` sends `amount` of the asset to `to`. */
export async function buildSweepTx(chain: Chain, from: string, to: string, sac: string, amount: bigint): Promise<string> {
  if (amount <= 0n) throw new Error("nothing to move");
  const account = await chain.server.getAccount(from);
  const tx = new TransactionBuilder(account, { fee: BASE_FEE, networkPassphrase: chain.passphrase })
    .addOperation(
      Operation.invokeContractFunction({
        contract: sac,
        function: "transfer",
        args: [new Address(from).toScVal(), new Address(to).toScVal(), nativeToScVal(amount, { type: "i128" })],
      }),
    )
    .setTimeout(300)
    .build();
  // Simulation fills in the resources and a source-account auth entry: the
  // transaction signature is the only signature needed.
  return (await chain.server.prepareTransaction(tx)).toXDR();
}

/** Signs a sweep transaction with a key held in memory (the key isn't kept). */
export function signWithKey(txXdr: string, key: Keypair, passphrase: string): string {
  const tx = TransactionBuilder.fromXDR(txXdr, passphrase);
  tx.sign(key);
  return tx.toXDR();
}

const fmt = (stroops: bigint) => {
  const whole = stroops / STROOPS;
  const frac = (stroops % STROOPS).toString().padStart(7, "0").replace(/0+$/, "");
  return frac ? `${whole}.${frac}` : whole.toString();
};

/** Circle's USDC issuer on Stellar testnet. */
export const USDC_TESTNET_ISSUER = "GBBD47IF6LWK7P7MDEVSCWR7DPUWV3NY3DTQEVFL4NAT4AQH3ZLLFLA5";

/** XLM and USDC, matched to the SAC ids the deployment uses (USDC is skipped if they disagree). */
export function sweepAssets(passphrase: string, sacs: { XLM: string; USDC: string }, usdcIssuer = USDC_TESTNET_ISSUER): SweepAsset[] {
  const out: SweepAsset[] = [{ code: "XLM", sac: sacs.XLM, asset: Asset.native() }];
  const usdc = new Asset("USDC", usdcIssuer);
  if (usdc.contractId(passphrase) === sacs.USDC) out.push({ code: "USDC", sac: sacs.USDC, asset: usdc });
  return out;
}

/** "12.5" from stroops. */
export const fromStroops = fmt;
