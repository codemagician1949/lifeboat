#!/usr/bin/env bun
/**
 * lifeboat: guardian signing (online or air-gapped), status, queue, testnet setup.
 *
 *   lifeboat keygen <file>                         new ML-DSA-65 guardian key (chmod 600)
 *   lifeboat whoami <keyfile>                      the key hash to give the owner
 *   lifeboat status <account>                      frozen? spent today? open transfers?
 *   lifeboat pending <account>                     queued transfers with countdowns
 *   lifeboat veto|freeze|rescue|approve ...        sign online and submit
 *   lifeboat recover <keyfile> <recovery-code>     guardian: propose the owner's NEW keys (from their new
 *                                                  phone's recovery code); waits 7 days, only the owner can cancel
 *   lifeboat request <account> <action> [arg]      build an unsigned request (QR + text) for an air-gapped signer
 *   lifeboat sign <keyfile> <request> [--qr | --png <dir> | --parts]
 *                                                  OFFLINE: sign a request; print the response as text,
 *                                                  as numbered terminal QR codes (--qr), or as PNG files (--png)
 *   lifeboat submit <response | file | part...>    submit a response produced offline (whole text, a file,
 *                                                  or the scanned QR parts in any order)
 *   lifeboat queue <account> <ownerKeyfile> <asset> <to> <amount>   owner (device Ed25519 key)
 *   lifeboat setup                                 deploy everything to testnet (scripts/deploy-testnet.ts)
 *
 * Env: LIFEBOAT_RPC (default testnet RPC), LIFEBOAT_SUBMITTER (S... fee payer;
 * default: a friendbot-funded testnet key kept in ~/.lifeboat/cli.json, chmod 600).
 * The submitter only pays fees. It never holds guardian or owner keys.
 */
import { existsSync, mkdirSync, readFileSync, writeFileSync, chmodSync } from "node:fs";
import { homedir } from "node:os";
import { randomBytes } from "node:crypto";
import { Keypair } from "@stellar/stellar-sdk";
import QRCode from "qrcode";
import {
  Chain,
  Ed25519Key,
  GuardianKey,
  LifeboatClient,
  qrParts,
  isQrPart,
  joinQrParts,
  parseRecoveryCode,
  parseOwnerKeyText,
  ownerKeyText,
  TESTNET,
  actionDigest,
  contractErrorName,
  scval as sv,
} from "@lifeboat/sdk";

const out = (s = "") => process.stdout.write(s + "\n");
const die = (msg: string): never => {
  process.stderr.write(`lifeboat: ${msg}\n`);
  process.exit(1);
};

const chain = () => new Chain(process.env.LIFEBOAT_RPC ?? TESTNET.rpcUrl, process.env.LIFEBOAT_PASSPHRASE ?? TESTNET.passphrase);

/** Reads a 32-byte hex seed from a key file. */
function readSeed(file: string): Uint8Array {
  if (!existsSync(file)) die(`no key file at ${file}`);
  const hex = readFileSync(file, "utf8").trim();
  if (!/^[0-9a-f]{64}$/i.test(hex)) die(`${file} is not a 32-byte hex seed`);
  return new Uint8Array(Buffer.from(hex, "hex"));
}

async function submitter(c: Chain): Promise<Keypair> {
  if (process.env.LIFEBOAT_SUBMITTER) return Keypair.fromSecret(process.env.LIFEBOAT_SUBMITTER);
  const dir = `${homedir()}/.lifeboat`;
  const file = `${dir}/cli.json`;
  if (!existsSync(file)) {
    mkdirSync(dir, { recursive: true });
    writeFileSync(file, JSON.stringify({ submitter: Keypair.random().secret() }));
    chmodSync(file, 0o600);
  }
  const kp = Keypair.fromSecret(JSON.parse(readFileSync(file, "utf8")).submitter);
  if (c.passphrase === TESTNET.passphrase) await c.fund(kp.publicKey());
  return kp;
}

const hex = (b: Uint8Array) => Buffer.from(b).toString("hex");
const usd = (v: bigint | null | undefined) => (v == null ? "unpriced" : `$${(Number(v) / 1e7).toFixed(2)}`);
const until = (ts: bigint) => {
  const s = Number(ts) - Math.floor(Date.now() / 1000);
  if (s <= 0) return "ready";
  const h = Math.floor(s / 3600);
  return `${h}h ${Math.floor((s % 3600) / 60)}m`;
};

// ---- air-gapped requests ---------------------------------------------------------

/** What the online machine sends to the air-gapped one (small enough for one QR). */
interface SignRequest {
  v: 1;
  passphrase: string;
  account: string;
  action: { type: string; id?: string; assets?: string[]; owners?: string[] };
  nonce: string;
  expiry: number;
}

function parseAction(type: string, arg?: string): sv.GuardianAction {
  switch (type) {
    case "veto":
      return { type: "Veto", id: BigInt(arg ?? die("veto needs a transfer id")) };
    case "approve":
      return { type: "Approve", id: BigInt(arg ?? die("approve needs a transfer id")) };
    case "veto-proposal":
      return { type: "VetoAdmin", id: BigInt(arg ?? die("veto-proposal needs a proposal id")) };
    case "freeze":
      return { type: "Freeze" };
    case "rescue":
      return { type: "Rescue", assets: (arg ?? die("rescue needs asset ids, comma-separated")).split(",") };
    case "start-inheritance":
      return { type: "StartInheritance" };
    case "recover":
      return { type: "ProposeRecovery", owners: parseRecoveryCode(arg ?? die("recover needs the owner's recovery code")).owners };
    default:
      return die(`unknown action ${type}`);
  }
}

const toWire = (a: sv.GuardianAction): SignRequest["action"] => ({
  type: a.type,
  ...("id" in a ? { id: a.id.toString() } : {}),
  ...("assets" in a ? { assets: a.assets } : {}),
  ...("owners" in a ? { owners: a.owners.map(ownerKeyText) } : {}),
});
const fromWire = (a: SignRequest["action"]): sv.GuardianAction =>
  (a.id != null
    ? { type: a.type, id: BigInt(a.id) }
    : a.assets
      ? { type: a.type, assets: a.assets }
      : a.owners
        ? { type: a.type, owners: a.owners.map(parseOwnerKeyText) }
        : { type: a.type }) as sv.GuardianAction;

const enc = (o: unknown) => "lifeboat:" + Buffer.from(JSON.stringify(o)).toString("base64url");
const dec = <T>(s: string): T => {
  const body = s.trim().replace(/^lifeboat:/, "");
  try {
    return JSON.parse(Buffer.from(body, "base64url").toString("utf8")) as T;
  } catch {
    return die("not a lifeboat payload");
  }
};

/** Human-readable summary the offline signer shows before signing. */
function describe(r: SignRequest): string {
  const a = r.action;
  const what =
    a.type === "Veto" ? `VETO queued transfer #${a.id}` :
    a.type === "Approve" ? `RELEASE queued transfer #${a.id} early` :
    a.type === "VetoAdmin" ? `VETO admin proposal #${a.id}` :
    a.type === "Rescue" ? `RESCUE ${a.assets?.length} asset(s) to the account's committed vault` :
    a.type === "Freeze" ? "FREEZE the account" :
    a.type === "ProposeRecovery" ? `RECOVER: make these the owner keys after a 7-day wait (only the owner can cancel):\n    ${a.owners?.join("\n    ")}\n  Only sign if the owner gave you this code in person or on a call you trust.` : a.type;
  return `${what}\n  account ${r.account}\n  network ${r.passphrase}\n  nonce ${r.nonce}, valid until ledger ${r.expiry}`;
}

// ---- commands ---------------------------------------------------------------------

const [cmd, ...args] = process.argv.slice(2);

async function main() {
  switch (cmd) {
    case "keygen": {
      const file = args[0] ?? die("usage: lifeboat keygen <file>");
      if (existsSync(file)) die(`${file} exists; refusing to overwrite a key`);
      writeFileSync(file, randomBytes(32).toString("hex") + "\n");
      chmodSync(file, 0o600);
      const g = new GuardianKey(readSeed(file));
      out(`New ML-DSA-65 guardian key written to ${file} (chmod 600). Back it up.`);
      out(`Guardian key hash (give this to the owner): ${hex(g.keyHash)}`);
      return;
    }
    case "whoami": {
      const g = new GuardianKey(readSeed(args[0] ?? die("usage: lifeboat whoami <keyfile>")));
      out(hex(g.keyHash));
      return;
    }
    case "status": {
      const c = chain();
      const a = new LifeboatClient(c, args[0] ?? die("usage: lifeboat status <account>"), await submitter(c));
      const s = await a.status();
      out(`${a.id}`);
      out(`  ${s.frozen ? "FROZEN (only rescue can move funds)" : "active"}`);
      out(`  instant left today: ${usd(s.instant_left)}   contact left: ${usd(s.contact_left)}`);
      out(`  open transfers: ${s.open_transfers}   open proposals: ${s.open_proposals}`);
      return;
    }
    case "pending": {
      const c = chain();
      const a = new LifeboatClient(c, args[0] ?? die("usage: lifeboat pending <account>"), await submitter(c));
      const list = await a.pending();
      if (!list.length) out("no queued transfers");
      for (const t of list) out(`#${t.id}  ${usd(t.usd)}  to ${t.to}  ${until(t.executable_after)}`);
      return;
    }
    case "veto":
    case "approve":
    case "freeze":
    case "rescue":
    case "veto-proposal": {
      const [keyfile, account, arg] = args;
      if (!keyfile || !account) die(`usage: lifeboat ${cmd} <keyfile> <account> [id|assets]`);
      const c = chain();
      const a = new LifeboatClient(c, account!, await submitter(c));
      const g = new GuardianKey(readSeed(keyfile!));
      const action = parseAction(cmd, arg);
      const r =
        action.type === "Approve" ? await a.approve([g], action.id) : await a.submitGuardian(action, await a.guardianSign(g, action));
      out(`✔ ${action.type} submitted: https://stellar.expert/explorer/testnet/tx/${r.hash}`);
      return;
    }
    case "recover": {
      const [keyfile, code] = args;
      if (!keyfile || !code) die("usage: lifeboat recover <keyfile> <recovery-code>");
      const r = parseRecoveryCode(code!);
      const c = chain();
      const a = new LifeboatClient(c, r.account, await submitter(c));
      const g = new GuardianKey(readSeed(keyfile!));
      const tx = await a.proposeRecovery(g, r.owners);
      out(`✔ recovery proposed (#${tx.returnValue}): new owner key(s) apply in 7 days unless the owner cancels`);
      out(`  https://stellar.expert/explorer/testnet/tx/${tx.hash}`);
      return;
    }
    case "request": {
      const [account, type, arg] = args;
      if (!account || !type) die("usage: lifeboat request <account> <veto|approve|freeze|rescue|veto-proposal|recover> [id|assets|recovery-code] --guardian <keyhash>");
      const gi = args.indexOf("--guardian");
      const keyHash = gi >= 0 ? args[gi + 1] : undefined;
      if (!keyHash) die("--guardian <keyhash> is needed to pick the next nonce (lifeboat whoami on the offline machine)");
      const c = chain();
      const a = new LifeboatClient(c, account!, await submitter(c));
      const action = parseAction(type!, arg);
      if (type === "recover" && parseRecoveryCode(arg!).account !== account) die("that recovery code is for a different account");
      const req: SignRequest = {
        v: 1,
        passphrase: c.passphrase,
        account: account!,
        action: toWire(action),
        nonce: (await a.nextNonce(new Uint8Array(Buffer.from(keyHash!, "hex")))).toString(),
        expiry: (await c.latestLedger()) + 17_280, // ~24h to carry it to the air-gapped machine and back
      };
      const text = enc(req);
      out(await QRCode.toString(text, { type: "terminal", small: true }));
      out(text);
      out(`\nScan or copy this into the offline machine: lifeboat sign <keyfile> '<request>'`);
      return;
    }
    case "sign": {
      // Runs offline: needs no network at all.
      const [keyfile, blob] = args;
      if (!keyfile || !blob) die("usage: lifeboat sign <keyfile> <request>");
      const req = dec<SignRequest>(blob!);
      if (req.v !== 1) die("unsupported request version");
      const g = new GuardianKey(readSeed(keyfile!));
      const action = fromWire(req.action);
      out("You are signing:\n  " + describe(req) + "\n");
      const digest = actionDigest(req.passphrase, req.account, action, BigInt(req.nonce), req.expiry);
      const sig = g.signDigest(digest);
      const resp = { v: 1, req, publicKey: Buffer.from(g.publicKey).toString("base64"), signature: Buffer.from(sig).toString("base64") };
      const text = enc(resp);
      const parts = qrParts(text);
      const pi = args.indexOf("--png");
      if (pi >= 0) {
        const dir = args[pi + 1] ?? die("--png needs a directory");
        mkdirSync(dir, { recursive: true });
        for (const [i, p] of parts.entries()) await QRCode.toFile(`${dir}/lifeboat-response-${i + 1}-of-${parts.length}.png`, p, { errorCorrectionLevel: "L", margin: 2 });
        out(`✔ wrote ${parts.length} QR codes to ${dir}/ (scan them in any order, then: lifeboat submit <part> <part> ...)`);
      } else if (args.includes("--parts")) {
        // The text a QR scanner reads from each code: one part per line.
        for (const p of parts) out(p);
      } else if (args.includes("--qr")) {
        for (const [i, p] of parts.entries()) {
          out(`\n── part ${i + 1} of ${parts.length} ──`);
          out(await QRCode.toString(p, { type: "terminal", small: true, errorCorrectionLevel: "L" }));
        }
        out(`\nScan all ${parts.length} parts in any order, then: lifeboat submit <part> <part> ...`);
      } else {
        out(text);
        out(`\n(${text.length} chars. For QR transport use --qr (terminal) or --png <dir>: ${parts.length} parts.)`);
      }
      return;
    }
    case "submit": {
      if (!args.length) die("usage: lifeboat submit <response | file | part...>");
      // Accept the whole response, a file holding it, or QR parts (as args or lines of a file).
      const inputs = args.flatMap((x) => (existsSync(x) ? readFileSync(x, "utf8").split(/\r?\n/) : [x])).map((x) => x.trim()).filter(Boolean);
      const blob = inputs.every(isQrPart) ? joinQrParts(inputs) : inputs.join("");
      const resp = dec<{ req: SignRequest; publicKey: string; signature: string }>(blob);
      const c = chain();
      if (resp.req.passphrase !== c.passphrase) die("this response was signed for a different network");
      const a = new LifeboatClient(c, resp.req.account, await submitter(c));
      const r = await a.submitGuardian(fromWire(resp.req.action), {
        publicKey: new Uint8Array(Buffer.from(resp.publicKey, "base64")),
        signature: new Uint8Array(Buffer.from(resp.signature, "base64")),
        nonce: BigInt(resp.req.nonce),
        expiryLedger: resp.req.expiry,
      });
      out(`✔ submitted: https://stellar.expert/explorer/testnet/tx/${r.hash}`);
      return;
    }
    case "queue": {
      const [account, keyfile, asset, to, amount] = args;
      if (!account || !keyfile || !asset || !to || !amount) die("usage: lifeboat queue <account> <ownerEd25519Keyfile> <asset> <to> <amountStroops> [--index N]");
      const ii = args.indexOf("--index");
      const c = chain();
      const a = new LifeboatClient(c, account!, await submitter(c));
      const owner = { index: ii >= 0 ? Number(args[ii + 1]) : 1, ed25519: new Ed25519Key(readSeed(keyfile!)) };
      const r = await a.queue(owner, asset!, to!, BigInt(amount!));
      const t = await a.getTransfer(BigInt(r.returnValue as bigint));
      out(`✔ queued #${t.id} (${usd(t.usd)}), executable in ${until(t.executable_after)}: https://stellar.expert/explorer/testnet/tx/${r.hash}`);
      return;
    }
    case "setup": {
      const p = Bun.spawn(["bun", "run", "deploy"], { cwd: new URL("../../../", import.meta.url).pathname, stdio: ["inherit", "inherit", "inherit"] });
      process.exit(await p.exited);
    }
    default:
      out(readFileSync(new URL(import.meta.url).pathname, "utf8").split("*/")[0]!.replace(/^#!.*\n\/\*\*\n/, "").replace(/^ \* ?/gm, ""));
      if (cmd && cmd !== "help" && cmd !== "--help") process.exit(1);
  }
}

main().catch((e) => die(`${contractErrorName(e) ?? e.message}${e.detail ? ` (${String(e.detail).slice(0, 200)})` : ""}`));
