/**
 * The app's connection to Lifeboat: config from the backend, a Chain for
 * simulation, the relayer as fee payer, and the wallet kept on this device.
 */
import {
  Chain,
  Ed25519Key,
  GuardianKey,
  LifeboatClient,
  Relay,
  VaultClient,
  deployDigest,
  scval as sv,
  DEFAULT_LIMITS,
  USD,
  type OwnerKeyHandle,
  type PendingTransfer,
  type Status,
} from "@lifeboat/sdk";
import { Keypair } from "@stellar/stellar-sdk";
import { createPasskey, hex, passkeySigner, passkeysAvailable, unhex, type StoredPasskey } from "./passkey";
import { practiceExitBlocker, storable } from "./practice";

import { API, type Config } from "./api";
export { API, type Config } from "./api";
import { usePoll } from "./hooks";
export { usePoll };

/**
 * Our own phones and test runs mark themselves with ?team=1 (once; ?team=0 undoes it), so the
 * public stats never count our activity as outside use.
 */
export function isTeamDevice(): boolean {
  try {
    const q = new URLSearchParams(location.search).get("team");
    if (q === "1") localStorage.setItem("lifeboat.team", "1");
    if (q === "0") localStorage.removeItem("lifeboat.team");
    return localStorage.getItem("lifeboat.team") === "1";
  } catch {
    return false;
  }
}

let envP: Promise<{ cfg: Config; chain: Chain; relay: Relay }> | null = null;
export function env() {
  envP ??= (async () => {
    const r = await fetch(`${API}/config`);
    if (!r.ok) throw new Error("Lifeboat backend unavailable");
    const cfg = (await r.json()) as Config;
    return { cfg, chain: new Chain(cfg.rpcUrl, cfg.passphrase), relay: new Relay(API, cfg.relayer, isTeamDevice() ? "team" : "visitor") };
  })();
  envP.catch(() => (envP = null));
  return envP;
}

export async function api<T = any>(path: string, body?: unknown): Promise<T> {
  const r = await fetch(API + path, body === undefined ? undefined : { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
  const j = await r.json();
  if (!r.ok) throw new Error(j.error ?? `request failed (${r.status})`);
  return j as T;
}

// ---- the wallet on this device -------------------------------------------------------

export interface Wallet {
  v: 1;
  createdAt: string;
  account: string;
  vault: string;
  decoy: string;
  passkey: StoredPasskey;
  guardianSeed: string; // practice: this device also plays the guardian
  recoverySeed: string; // the Recovery Kit (shown once; kept here only in practice mode)
  freezeSeed: string; // freeze-only key
  decoySeed: string; // decoy owner (device key)
  decoyGuardianSeed: string;
  pinHash: string;
  duressHash: string;
  instantCapUsd: number;
  txs: Record<string, string>;
  /** Set on a phone that took over through owner recovery: it is the owner
   * only (no guardian key, no recovery key, no freeze-only key, no decoy). */
  recovered?: boolean;
  /** `false` once the owner left practice mode (see `leavePractice`): this
   * device then holds no recovery key and no guardian key, enforced on every
   * save. Absent or `true`: practice mode, every role on one device. */
  practice?: boolean;
  /** Key hashes (hex) of practice guardians whose keys this device deleted when it
   * left practice mode. Their removal waits 7 days on-chain; until then the app
   * labels them so they never look like an independent guardian. */
  retiredGuardians?: string[];
}

/** True while this device still plays every role (practice mode). */
export const isPractice = (w: Wallet) => w.practice !== false && !w.recovered;

const KEY = "lifeboat.wallet.v1";
export const loadWallet = (): Wallet | null => {
  try {
    return JSON.parse(localStorage.getItem(KEY) ?? "null");
  } catch {
    return null;
  }
};
/** Saves the wallet. Outside practice mode the recovery key is never
 * written to this device, whatever the caller passed. */
export const saveWallet = (w: Wallet) => localStorage.setItem(KEY, JSON.stringify(storable(w)));
export const clearWallet = () => localStorage.removeItem(KEY);

export async function pinHash(pin: string, salt: string) {
  const d = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(`lifeboat-pin:${salt}:${pin}`));
  return hex(new Uint8Array(d));
}

const seed = () => hex(crypto.getRandomValues(new Uint8Array(32)));

export interface Session {
  mode: "owner" | "decoy";
  account: string;
  vault: string;
  owner: OwnerKeyHandle;
  guardian: GuardianKey;
  instantCapUsd: number;
}

const gcache = new Map<string, GuardianKey>();
const guardianFrom = (s: string) => {
  let g = gcache.get(s);
  if (!g) gcache.set(s, (g = new GuardianKey(unhex(s))));
  return g;
};

export function sessionFor(w: Wallet, mode: "owner" | "decoy"): Session {
  return mode === "owner"
    ? { mode, account: w.account, vault: w.vault, owner: { index: 0, passkey: passkeySigner(w.passkey) }, guardian: guardianFrom(w.guardianSeed), instantCapUsd: w.instantCapUsd }
    : { mode, account: w.decoy, vault: "", owner: { index: 0, ed25519: new Ed25519Key(unhex(w.decoySeed)) }, guardian: guardianFrom(w.decoyGuardianSeed), instantCapUsd: 25 };
}

export const guardianKey = guardianFrom;

/** Account code of the attested v0.3.2 release (SHA256SUMS), the first with the Dec 29 fixes. */
export const ACCOUNT_WASM_V032 = "b35929e7c523decf537b97074ae90a46b02e70e3c96d22eebbefc7e0a1385c6e";

/** SHA-256 of the Wasm a contract runs, fetched from the chain (read-only; same check as /proof). */
export async function contractCodeHash(id: string): Promise<string> {
  const { chain } = await env();
  const wasm = await chain.server.getContractWasmByContractId(id);
  return hex(new Uint8Array(await crypto.subtle.digest("SHA-256", new Uint8Array(wasm))));
}

/**
 * Whether anyone other than this phone can veto or rescue. Practice mode keeps the
 * guardian key here; after leaving it, a deleted practice guardian stays on-chain for
 * 7 days and protects nothing. The decoy never shows this (it must look normal).
 */
export function useGuardianStatus(session: Session, wallet: Wallet): "independent" | "practice" | "none" | undefined {
  const cfg = usePoll(async () => (await client(session.account)).config() as Promise<{ guardians: Uint8Array[] }>, [session.account], 30000);
  if (session.mode !== "owner" || !cfg.data) return undefined;
  const mine = Array.from(session.guardian.keyHash, (x) => x.toString(16).padStart(2, "0")).join("");
  const retired = wallet.retiredGuardians ?? [];
  const gs = cfg.data.guardians.map((g) => Array.from(g instanceof Uint8Array ? g : new Uint8Array(g as ArrayLike<number>), (x) => x.toString(16).padStart(2, "0")).join(""));
  if (gs.some((g) => g !== mine && !retired.includes(g))) return "independent";
  return isPractice(wallet) ? "practice" : "none";
}

/**
 * Leaves practice mode. Enforced, not just labelled:
 * 1. Refused unless the account already has a guardian whose key is NOT on
 *    this device (someone who joined through /join on their own phone).
 * 2. Refused unless the owner types the start of the Recovery Kit (proof it
 *    was written down), because the copy here is about to be deleted.
 * 3. Proposes removing this device's practice guardian on-chain (7 days,
 *    the removed guardian can't veto), then deletes the practice guardian
 *    key and the recovery key from this device. `saveWallet` refuses to
 *    store a recovery key from then on.
 */
export async function leavePractice(w: Wallet, owner: Session["owner"], kitStart: string): Promise<{ wallet: Wallet; hash: string }> {
  if (!isPractice(w)) throw new Error("This device already left practice mode.");
  const local = hex(guardianFrom(w.guardianSeed).keyHash);
  const c = await client(w.account);
  const guardians = ((await c.config()).guardians as Uint8Array[]).map((g) => hex(new Uint8Array(g)));
  const blocker = practiceExitBlocker(guardians, local, w.recoverySeed, kitStart);
  if (blocker) throw new Error(blocker);
  const r = guardians.includes(local) ? await c.propose(owner, { type: "RemoveGuardian", keyHash: unhex(local) }) : { hash: "" };
  const retiredGuardians = [...new Set([...(w.retiredGuardians ?? []), local])];
  const next: Wallet = { ...w, practice: false, recoverySeed: "", guardianSeed: seed(), retiredGuardians };
  saveWallet(next);
  return { wallet: next, hash: r.hash };
}
export const freezeKey = (w: Wallet) => new Ed25519Key(unhex(w.freezeSeed));

// ---- onboarding: deploy everything ------------------------------------------------------

export type Step = "passkey" | "keys" | "vault" | "sign" | "deploy" | "link" | "decoy" | "fund" | "done";

export async function createLifeboat(
  opts: { name: string; instantCapUsd: number; pin: string; duressPin: string; passkey?: StoredPasskey },
  onStep: (s: Step, info?: string) => void,
): Promise<Wallet> {
  const { cfg, chain, relay } = await env();
  onStep("passkey");
  const passkey: StoredPasskey =
    opts.passkey ?? (passkeysAvailable() ? await createPasskey(opts.name) : { kind: "soft", secret: seed() });
  const owner = passkeySigner(passkey);

  onStep("keys");
  const w: Partial<Wallet> = {
    v: 1,
    createdAt: new Date().toISOString(),
    passkey,
    guardianSeed: seed(),
    recoverySeed: seed(),
    freezeSeed: seed(),
    decoySeed: seed(),
    decoyGuardianSeed: seed(),
    instantCapUsd: opts.instantCapUsd,
    txs: {},
  };
  const guardian = guardianFrom(w.guardianSeed!);
  const recovery = guardianFrom(w.recoverySeed!);
  await new Promise((r) => setTimeout(r, 50));

  onStep("vault");
  const v = await api<{ id: string; hash: string }>("/vault", {
    config: sv
      .vaultConfig({ owner: { passkey: owner.publicKey }, recoveryKey: recovery.keyHash, guardians: [guardian.keyHash], recoveryWithGuardian: true, heir: null })
      .toXDR("base64"),
  });
  w.vault = v.id;
  w.txs!.vault = v.hash;

  const limits = { ...DEFAULT_LIMITS, instantCap: BigInt(opts.instantCapUsd) * USD, contactCap: BigInt(opts.instantCapUsd * 5) * USD };
  const config: sv.Config = {
    owners: [{ passkey: owner.publicKey }],
    guardians: [guardian.keyHash],
    freezeKey: freezeKey(w as Wallet).publicKey,
    vault: v.id,
    heir: null,
    priceGuard: cfg.priceGuard,
    limits,
  };
  onStep("sign");
  const digest = deployDigest(chain.passphrase, cfg.factory, config);
  const proof = await owner.sign(digest);
  onStep("deploy");
  const dep = await chain.invoke(relay, cfg.factory, "deploy", [sv.config(config), sv.ownerProof({ passkey: proof })]);
  w.account = dep.returnValue as string;
  w.txs!.deploy = dep.hash;
  // The app's pre-funding check: the deployed config is exactly what was signed.
  const onchain = (await new LifeboatClient(chain, w.account, relay).config()) as { vault: string; guardians: unknown[] };
  if (onchain.vault !== v.id || onchain.guardians.length !== 1) throw new Error("Deployed config does not match what you signed. Not funding it.");

  // One clock: the vault counts this account's activity as yours, so using
  // the app keeps the vault's inheritance switch from firing. Not fatal: if it
  // fails here, Settings → "If something happens to me" offers it again.
  onStep("link");
  try {
    const l = await new VaultClient(chain, v.id, relay).linkAccount(owner, w.account);
    w.txs!.link = l.hash;
  } catch (e) {
    console.warn("vault link failed; offered again in Settings", e);
  }

  onStep("decoy");
  const decoy = await deployDecoy(w.decoySeed!, w.decoyGuardianSeed!);
  w.decoy = decoy.id;
  w.txs!.decoy = decoy.hash;

  onStep("fund");
  const f1 = await api<{ hash: string }>("/faucet", { account: w.account, amount: 250 });
  const f2 = await api<{ hash: string }>("/faucet", { account: w.decoy, amount: 60 });
  w.txs!.fund = f1.hash;
  w.txs!.fundDecoy = f2.hash;

  w.pinHash = await pinHash(opts.pin, w.account);
  w.duressHash = await pinHash(opts.duressPin, w.account);
  saveWallet(w as Wallet);
  onStep("done");
  return w as Wallet;
}

/** The decoy: same Wasm, its own device key and guardian, a small instant
 * cap and an unlinked "vault". The contract never knows it's a decoy. */
async function deployDecoy(decoySeed: string, decoyGuardianSeed: string) {
  const { cfg, chain, relay } = await env();
  const decoyOwner = new Ed25519Key(unhex(decoySeed));
  const decoyCfg: sv.Config = {
    owners: [{ ed25519: decoyOwner.publicKey }],
    guardians: [guardianFrom(decoyGuardianSeed).keyHash],
    freezeKey: null,
    vault: Keypair.random().publicKey(), // the decoy's own "vault": a plain address, unlinked to the real one
    heir: null,
    priceGuard: cfg.priceGuard,
    limits: { ...DEFAULT_LIMITS, instantCap: 25n * USD, contactCap: 25n * USD },
  };
  const dd = deployDigest(chain.passphrase, cfg.factory, decoyCfg);
  const r = await chain.invoke(relay, cfg.factory, "deploy", [sv.config(decoyCfg), sv.ownerProof({ ed25519: decoyOwner.sign(dd) })]);
  return { id: r.returnValue as string, hash: r.hash };
}

export type RearmStep = "decoy" | "fund" | "propose" | "done";

/**
 * A phone that took over through owner recovery has no decoy and no
 * freeze-only key (they were on the lost phone). This sets them up again:
 * a new decoy wallet, a new freeze-only key proposed through the 48h
 * vetoable admin path (guardians are alerted), and a duress PIN.
 * Until the key change applies, the duress PIN opens the decoy but can't
 * freeze the real wallet: the app says so.
 */
export async function rearmDuress(w: Wallet, duressPin: string, onStep: (s: RearmStep) => void): Promise<Wallet> {
  const duressHash = await pinHash(duressPin, w.account);
  if (duressHash === w.pinHash) throw new Error("The duress PIN must be different from your everyday PIN.");
  const { chain, relay } = await env();
  const next: Wallet = { ...w, freezeSeed: seed(), decoySeed: seed(), decoyGuardianSeed: seed(), txs: { ...w.txs } };
  onStep("decoy");
  const d = await deployDecoy(next.decoySeed, next.decoyGuardianSeed);
  next.decoy = d.id;
  next.txs.decoy = d.hash;
  onStep("fund");
  next.txs.fundDecoy = (await api<{ hash: string }>("/faucet", { account: d.id, amount: 60 })).hash;
  onStep("propose");
  const owner = sessionFor(w, "owner").owner;
  const r = await new LifeboatClient(chain, w.account, relay).propose(owner, { type: "SetFreezeKey", key: freezeKey(next).publicKey });
  next.txs.freezeKeyProposal = r.hash;
  next.duressHash = duressHash;
  saveWallet(next);
  onStep("done");
  return next;
}

/** True once the account's on-chain freeze-only key is this device's key. */
export async function freezeKeyActive(w: Wallet) {
  if (!w.freezeSeed) return false;
  const cfg = await (await client(w.account)).config();
  const k = cfg.freeze_key as Uint8Array | Buffer | null | undefined;
  return !!k && hex(new Uint8Array(k)) === hex(freezeKey(w).publicKey);
}

// ---- reads -------------------------------------------------------------------------------

export interface Snapshot {
  status: Status;
  pending: PendingTransfer[];
  balance: bigint;
  balanceUsd: number | null;
  priceUsd: number | null;
}

export async function snapshot(account: string): Promise<Snapshot> {
  const { cfg, chain, relay } = await env();
  const c = new LifeboatClient(chain, account, relay);
  const [status, pending, balance, price] = await Promise.all([
    c.status(),
    c.pending(),
    chain.read(cfg.relayer, cfg.assets.XLM, "balance", [sv.addr(account)]) as Promise<bigint>,
    chain.read(cfg.relayer, cfg.priceGuard, "price", [sv.addr(cfg.assets.XLM)]) as Promise<bigint | null>,
  ]);
  const p = price == null ? null : Number(price) / 1e7;
  return { status, pending, balance: BigInt(balance), priceUsd: p, balanceUsd: p == null ? null : (Number(balance) / 1e7) * p };
}

export async function client(account: string) {
  const { chain, relay } = await env();
  return new LifeboatClient(chain, account, relay);
}

export async function vaultClient(id: string) {
  const { chain, relay } = await env();
  return new VaultClient(chain, id, relay);
}

export interface HistoryEvent {
  id: string;
  ledger: number;
  at: string;
  contract: string;
  name: string;
  topics: unknown[];
  data: Record<string, unknown>;
  tx: string;
}

export const xlmFor = (usd: number, priceUsd: number) => BigInt(Math.round((usd / priceUsd) * 1e7));
