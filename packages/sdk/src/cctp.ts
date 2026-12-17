/**
 * "Deposit from any chain": USDC from another chain into a Lifeboat through
 * Circle CCTP V2 and Circle's Stellar CctpForwarder.
 *
 * Flow (testnet: Base Sepolia → Stellar testnet):
 *  1. On the source chain the sender calls `depositForBurnWithHook` with
 *     mintRecipient = destinationCaller = the Stellar CctpForwarder, and
 *     hookData naming the Lifeboat's C-address.
 *  2. Circle's attestation service (Iris) signs the burn message.
 *  3. Anyone calls `mint_and_forward(message, attestation)` on the forwarder;
 *     it mints USDC and forwards it to the address in the hookData.
 *
 * Nothing here needs a Lifeboat key: money only comes IN. Amounts on EVM
 * chains have 6 decimals; Stellar USDC has 7 (×10).
 */
import { StrKey } from "@stellar/stellar-sdk";
import { keccak_256 } from "@noble/hashes/sha3.js";
import type { Chain, Source } from "./chain.ts";
import * as sv from "./scval.ts";

export const STELLAR_DOMAIN = 27;

export interface CctpSource {
  name: string;
  chainId: number;
  domain: number;
  usdc: string;
  tokenMessenger: string;
  rpc: string;
  explorer: string;
}

/** Testnet routes (Circle docs, CCTP V2 testnet contract addresses). */
export const CCTP_TESTNET = {
  iris: "https://iris-api-sandbox.circle.com",
  stellar: {
    domain: STELLAR_DOMAIN,
    forwarder: "CA66Q2WFBND6V4UEB7RD4SAXSVIWMD6RA4X3U32ELVFGXV5PJK4T4VSZ",
    messageTransmitter: "CBJ6MTCKKZG73PMDZCJMSFRD7DQEMI4FKDH7CGDSV4W6FHCRBCQAVVJY",
    tokenMessengerMinter: "CDNG7HXAPBWICI2E3AUBP3YZWZELJLYSB6F5CC7WLDTLTHVM74SLRTHP",
    usdc: "CBIELTK6YBZJU5UP2WWQEUCYKLPU6AUNZ2BQ4WWFEIE3USCIHMXQDAMA",
  },
  sources: {
    baseSepolia: {
      name: "Base Sepolia",
      chainId: 84532,
      domain: 6,
      usdc: "0x036CbD53842c5426634e7929541eC2318f3dCF7e",
      tokenMessenger: "0x8FE6B999Dc680CcFDD5Bf7EB0974218be2542DAA",
      rpc: "https://sepolia.base.org",
      explorer: "https://sepolia.basescan.org",
    } satisfies CctpSource,
    // Checked on-chain 2026-12-17: TokenMessengerV2 at the same address,
    // localMessageTransmitter 0xE737…e275 reports localDomain() = 0.
    ethSepolia: {
      name: "Ethereum Sepolia",
      chainId: 11155111,
      domain: 0,
      usdc: "0x1c7D4B196Cb0C7B01d743Fbc6116a902379C7238",
      tokenMessenger: "0x8FE6B999Dc680CcFDD5Bf7EB0974218be2542DAA",
      rpc: "https://ethereum-sepolia-rpc.publicnode.com",
      explorer: "https://sepolia.etherscan.io",
    } satisfies CctpSource,
  },
} as const;

const hex = (b: Uint8Array) => Array.from(b, (x) => x.toString(16).padStart(2, "0")).join("");
const unhex = (h: string) => {
  const s = h.startsWith("0x") ? h.slice(2) : h;
  if (s.length % 2 || /[^0-9a-f]/i.test(s)) throw new Error("bad hex");
  return Uint8Array.from(s.match(/../g) ?? [], (x) => parseInt(x, 16));
};
const word = (n: bigint) => {
  if (n < 0n || n >= 1n << 256n) throw new Error("uint256 out of range");
  return n.toString(16).padStart(64, "0");
};
const u32be = (n: number) => n.toString(16).padStart(8, "0");

/** A Stellar contract address as the bytes32 CCTP uses (its 32-byte contract id). */
export const contractBytes32 = (c: string) => "0x" + hex(StrKey.decodeContract(c));

/**
 * Forwarder hookData: 24 zero bytes, u32 version (0), u32 length, then the
 * UTF-8 strkey of the final recipient (G..., C... or M...).
 */
export function forwardHookData(recipient: string): string {
  if (!StrKey.isValidContract(recipient) && !StrKey.isValidEd25519PublicKey(recipient) && !StrKey.isValidMed25519PublicKey(recipient)) {
    throw new Error("recipient must be a Stellar address");
  }
  const s = new TextEncoder().encode(recipient);
  return "0x" + "00".repeat(24) + u32be(0) + u32be(s.length) + hex(s);
}

const selector = (sig: string) => hex(keccak_256(new TextEncoder().encode(sig))).slice(0, 8);
const addrWord = (a: string) => {
  if (!/^0x[0-9a-fA-F]{40}$/.test(a)) throw new Error("bad EVM address");
  return a.slice(2).toLowerCase().padStart(64, "0");
};

/** ERC-20 `approve(spender, amount)` calldata. */
export const erc20ApproveData = (spender: string, amount: bigint) => "0x" + selector("approve(address,uint256)") + addrWord(spender) + word(amount);

/** ERC-20 `balanceOf(owner)` / `allowance(owner, spender)` calldata. */
export const erc20BalanceOfData = (owner: string) => "0x" + selector("balanceOf(address)") + addrWord(owner);
export const erc20AllowanceData = (owner: string, spender: string) => "0x" + selector("allowance(address,address)") + addrWord(owner) + addrWord(spender);

export interface BurnParams {
  /** USDC amount on the source chain, 6 decimals. */
  amount: bigint;
  /** The Lifeboat (C...) that should receive it. */
  recipient: string;
  source: CctpSource;
  forwarder?: string;
  /** Max fee in source-chain USDC units (fast transfers charge one). */
  maxFee?: bigint;
  /** 1000 = fast (soft finality), 2000 = standard. */
  minFinality?: number;
}

/**
 * Calldata for TokenMessengerV2.depositForBurnWithHook(uint256 amount,
 * uint32 destinationDomain, bytes32 mintRecipient, address burnToken,
 * bytes32 destinationCaller, uint256 maxFee, uint32 minFinalityThreshold,
 * bytes hookData). Mint recipient and destination caller are both the
 * Stellar forwarder, so only it can mint and it must forward to `recipient`.
 */
export function depositForBurnWithHookData(p: BurnParams): string {
  const fwd = contractBytes32(p.forwarder ?? CCTP_TESTNET.stellar.forwarder).slice(2);
  const hook = forwardHookData(p.recipient).slice(2);
  const hookLen = hook.length / 2;
  const padded = hook + "00".repeat((32 - (hookLen % 32)) % 32);
  return (
    "0x" +
    selector("depositForBurnWithHook(uint256,uint32,bytes32,address,bytes32,uint256,uint32,bytes)") +
    word(p.amount) +
    word(BigInt(STELLAR_DOMAIN)) +
    fwd +
    addrWord(p.source.usdc) +
    fwd +
    word(p.maxFee ?? 0n) +
    word(BigInt(p.minFinality ?? 2000)) +
    word(8n * 32n) + // offset of `bytes hookData` (8 head words)
    word(BigInt(hookLen)) +
    padded
  );
}

export interface CctpMessage {
  version: number;
  sourceDomain: number;
  destinationDomain: number;
  nonce: string;
  destinationCaller: string;
  burnToken: string;
  mintRecipient: string;
  /** Source-chain units (6 decimals). */
  amount: bigint;
  maxFee: bigint;
  feeExecuted: bigint;
  /** The forwarder's final recipient, from hookData (if present). */
  forwardTo?: string;
}

/**
 * Parses a CCTP V2 message: a 148-byte header, then the burn message body
 * (version, burnToken, mintRecipient, amount, messageSender, maxFee,
 * feeExecuted, expirationBlock, hookData).
 */
export function parseCctpMessage(message: string | Uint8Array): CctpMessage {
  const b = typeof message === "string" ? unhex(message) : message;
  if (b.length < 376) throw new Error("CCTP message too short");
  const u32 = (o: number) => new DataView(b.buffer, b.byteOffset + o, 4).getUint32(0);
  const w = (o: number) => "0x" + hex(b.slice(o, o + 32));
  const big = (o: number) => BigInt(w(o));
  const body = 148;
  let forwardTo: string | undefined;
  const hook = b.slice(body + 228);
  if (hook.length >= 32 && hook.slice(0, 24).every((x) => x === 0)) {
    const dv = new DataView(hook.buffer, hook.byteOffset);
    const len = dv.getUint32(28);
    if (dv.getUint32(24) === 0 && 32 + len <= hook.length) forwardTo = new TextDecoder().decode(hook.slice(32, 32 + len));
  }
  return {
    version: u32(0),
    sourceDomain: u32(4),
    destinationDomain: u32(8),
    nonce: w(12),
    destinationCaller: w(108),
    burnToken: w(body + 4),
    mintRecipient: w(body + 36),
    amount: big(body + 68),
    maxFee: big(body + 132),
    feeExecuted: big(body + 164),
    forwardTo,
  };
}

/** Is this message a CCTP mint into the given Lifeboat through the forwarder? */
export function isDepositTo(m: CctpMessage, lifeboat: string, forwarder: string = CCTP_TESTNET.stellar.forwarder): boolean {
  const fwd = contractBytes32(forwarder);
  return m.destinationDomain === STELLAR_DOMAIN && m.mintRecipient === fwd && m.forwardTo === lifeboat;
}

export interface IrisMessage {
  message: string;
  attestation: string;
  status: string;
}

/** Polls Circle's attestation service for the burn in `txHash` on `domain`. */
export async function irisMessages(sourceDomain: number, txHash: string, base: string = CCTP_TESTNET.iris, f: typeof fetch = fetch): Promise<IrisMessage[]> {
  const r = await f(`${base}/v2/messages/${sourceDomain}?transactionHash=${encodeURIComponent(txHash)}`);
  if (r.status === 404) return [];
  if (!r.ok) throw new Error(`iris ${r.status}`);
  const j = (await r.json()) as { messages?: IrisMessage[] };
  return j.messages ?? [];
}

export async function waitForAttestation(
  sourceDomain: number,
  txHash: string,
  opts: { tries?: number; every?: number; base?: string; fetch?: typeof fetch } = {},
): Promise<IrisMessage> {
  for (let i = 0; i < (opts.tries ?? 120); i++) {
    const ms = await irisMessages(sourceDomain, txHash, opts.base, opts.fetch);
    const done = ms.find((m) => m.status === "complete" && m.attestation && m.attestation !== "PENDING");
    if (done) return done;
    await new Promise((r) => setTimeout(r, opts.every ?? 5000));
  }
  throw new Error("attestation not ready yet");
}

/** Mints on Stellar and forwards to the Lifeboat. Callable by anyone (here: a fee sponsor). */
export function mintAndForward(chain: Chain, submitter: Source, m: IrisMessage, forwarder: string = CCTP_TESTNET.stellar.forwarder) {
  return chain.invoke(submitter, forwarder, "mint_and_forward", [sv.bytes(unhex(m.message)), sv.bytes(unhex(m.attestation))]);
}

/** Fast-transfer fee for `amount` (ceil), from Circle's fee table (basis points). */
export async function fastFee(amount: bigint, sourceDomain: number, base: string = CCTP_TESTNET.iris, f: typeof fetch = fetch): Promise<bigint> {
  const r = await f(`${base}/v2/burn/USDC/fees/${sourceDomain}/${STELLAR_DOMAIN}`);
  if (!r.ok) throw new Error(`iris fees ${r.status}`);
  const rows = (await r.json()) as { finalityThreshold: number; minimumFee: number }[];
  const bps = rows.find((x) => x.finalityThreshold === 1000)?.minimumFee ?? 0;
  const scaled = BigInt(Math.round(bps * 100)); // hundredths of a bp
  return (amount * scaled + 999_999n) / 1_000_000n;
}
