/**
 * Proof: check Lifeboat's public claims against public sources only.
 *
 * Every check reads the Stellar testnet (Soroban RPC, Horizon) or GitHub
 * directly. No keys, no wallet, no Lifeboat server is trusted for the answer.
 * The same code runs as `bun run proof` and as the /proof page of the web app.
 *
 *   build    the Wasm running on-chain is byte-for-byte the attested release
 *            (sha256 of on-chain code == GitHub's own digest of the release asset)
 *   factory  the factory exposes no admin, upgrade, pause or withdraw function
 *   demo     each key demo transaction succeeded, called the function we say,
 *            and moved money only where we say (Horizon balance changes)
 *   live     current contract state agrees: rescue destination is the vault;
 *            the vetoed transfer is vetoed and nobody can execute it
 *   app      the live API serves the same attested contracts
 *   ci       the latest CI run on main (contracts, TypeScript, Kani) passed
 */
import { Address, Operation, TransactionBuilder, Account, contract, nativeToScVal, rpc, scValToNative, xdr } from "@stellar/stellar-sdk";

export type ProofStatus = "pass" | "fail" | "skip";
export type ProofCheck = { group: string; claim: string; status: ProofStatus; evidence: string; link?: string };

export type ProofInput = {
  deployments: {
    factory: string;
    vault: string;
    priceGuard: string;
    radar?: string;
    account: string;
    decoy: string;
    deployer: string;
    people: Record<string, string>;
    /** Which attested release each contract was deployed from (`contracts` overrides `tag` per package). */
    release?: { tag?: string; contracts?: Record<string, string> };
  };
  demo: { account: string; vault: string; decoy: string; ranAt: string; xlmUsd?: number | string; scenes: { scene: string; result: string; tx?: string }[] };
  /** Optional: the last real CCTP deposit (deployments/testnet-cctp.json). */
  cctp?: { source: string; burnLink: string; lifeboat: string; mintTx: string; received: string; ok: boolean; at: string };
  /** Optional: a real Semaphore proof for the radar (deployments/testnet-zk.json). */
  zk?: { radar: string; verifyTx: string; proof: { target: string; other: string; depth: number; root: string; nullifier: string; a: string; b: string; c: string } };
  repo?: string;
  release?: string;
  rpcUrl?: string;
  horizonUrl?: string;
  passphrase?: string;
  apiUrl?: string;
  fetch?: typeof fetch;
  /** Evidence shown when GitHub's rate limit stops a check (the check is then "skip", not "fail"). */
  rateLimitNote?: string;
};

/** GitHub refused for its rate limit: the claim wasn't checked, which isn't the same as false. */
export class GitHubRateLimited extends Error {}

/** True when a GitHub API response is a rate-limit refusal (429, or 403 with the limit used up). */
export function isGitHubRateLimit(url: string, status: number, headers: Headers): boolean {
  if (!url.startsWith("https://api.github.com/")) return false;
  if (status === 429) return true;
  return status === 403 && (headers.get("x-ratelimit-remaining") === "0" || headers.has("retry-after"));
}

const EXPERT = "https://stellar.expert/explorer/testnet";
const hex = (b: ArrayBuffer | Uint8Array) => [...new Uint8Array(b instanceof Uint8Array ? b : new Uint8Array(b))].map((x) => x.toString(16).padStart(2, "0")).join("");
const short = (a: string) => `${a.slice(0, 4)}…${a.slice(-4)}`;

/** What a demo transaction must show on Horizon. */
type Expect = { fn?: RegExp; contract?: "account" | "factory" | "decoy" | "vault"; moves?: { from: string; to: string }[]; noMoves?: boolean; allFromAccountTo?: string };

export function demoExpectations(d: ProofInput["demo"], people: Record<string, string>): { match: RegExp; claim: string; expect: Expect }[] {
  return [
    { match: /^Onboard/, claim: "Mum's Lifeboat was deployed by the factory", expect: { fn: /^deploy$/, contract: "factory" } },
    { match: /^Coffee/, claim: "A $5 coffee went out instantly, to the shop and nowhere else", expect: { moves: [{ from: d.account, to: people.bob! }] } },
    { match: /vetoes it with ML-DSA/, claim: "A guardian's ML-DSA-65 veto stopped the thief's queued transfer (no money moved)", expect: { fn: /^veto$/, contract: "account", noMoves: true } },
    { match: /vetoes the contact proposal/, claim: "A guardian vetoed the thief's 'add me as a contact' proposal", expect: { fn: /^veto/, contract: "account", noMoves: true } },
    { match: /releases it early/, claim: "Early release paid the landlord the owner chose, nobody else", expect: { fn: /^guardian_approve$/, contract: "account", moves: [{ from: d.account, to: people.landlord! }] } },
    { match: /decoy wallet really pays/, claim: "The decoy (a separate account) really paid the robber's address", expect: { moves: [{ from: d.decoy, to: people.robber! }] } },
    { match: /silently freezes/, claim: "A freeze() call froze the real Lifeboat (no money moved)", expect: { fn: /^freeze/, contract: "account", noMoves: true } },
    { match: /rescues everything/, claim: "Every asset the guardian's rescue moved went to Mum's vault, nowhere else", expect: { fn: /^rescue$/, contract: "account", allFromAccountTo: d.vault } },
    { match: /^Vault withdrawal/, claim: "The two-key vault paid back to Mum's Lifeboat", expect: { moves: [{ from: d.vault, to: d.account }] } },
    { match: /pre-freeze vault swap is void/, claim: "The thief's vault swap, proposed before the freeze, was void after the unfreeze and closed (no money moved)", expect: { fn: /^drop_stale$/, contract: "account", noMoves: true } },
  ];
}

type HorizonOp = {
  type: string;
  transaction_successful: boolean;
  parameters?: { type: string; value: string }[];
  asset_balance_changes?: { type: string; from?: string; to?: string; amount: string; asset_code?: string; asset_type: string }[];
};

/** Check one demo tx against its expectation. Pure, so it's unit-tested. */
export function judgeOps(ops: HorizonOp[], exp: Expect, who: { account: string; factory: string; decoy: string; vault: string }, xlmUsd?: number): { ok: boolean; why: string } {
  const amt = (a: string, code?: string) => `${Number(a).toLocaleString("en-US", { maximumFractionDigits: 2 })} ${code ?? "XLM"}${!code && xlmUsd ? ` (≈$${(Number(a) * xlmUsd).toFixed(2)})` : ""}`;
  const op = ops.find((o) => o.type === "invoke_host_function");
  if (!op) return { ok: false, why: "no contract call in this transaction" };
  if (!op.transaction_successful) return { ok: false, why: "transaction failed" };
  const p = op.parameters ?? [];
  const contractId = p[0] ? Address.fromScVal(xdr.ScVal.fromXDR(p[0].value, "base64")).toString() : "";
  const fn = p[1] ? String(scValToNative(xdr.ScVal.fromXDR(p[1].value, "base64"))) : "";
  const moves = (op.asset_balance_changes ?? []).filter((c) => c.type === "transfer");
  const bits: string[] = [`${fn}() on ${short(contractId)}`];
  if (exp.fn && !exp.fn.test(fn)) return { ok: false, why: `called ${fn}, expected ${exp.fn}` };
  if (exp.contract && contractId !== who[exp.contract]) return { ok: false, why: `called ${short(contractId)}, expected the ${exp.contract} ${short(who[exp.contract])}` };
  if (exp.noMoves && moves.length) return { ok: false, why: `${moves.length} transfer(s) happened; expected none` };
  if (exp.noMoves) bits.push("no money moved");
  for (const m of exp.moves ?? []) {
    const hit = moves.find((x) => x.from === m.from && x.to === m.to);
    if (!hit) return { ok: false, why: `no transfer ${short(m.from)} → ${short(m.to)}` };
    bits.push(`${amt(hit.amount, hit.asset_code)} ${short(m.from)} → ${short(m.to)}`);
  }
  if (exp.allFromAccountTo) {
    const out = moves.filter((x) => x.from === who.account);
    if (!out.length) return { ok: false, why: "nothing left the account" };
    const stray = out.filter((x) => x.to !== exp.allFromAccountTo);
    if (stray.length) return { ok: false, why: `money went to ${stray.map((s) => short(s.to ?? "?")).join(", ")}` };
    bits.push(`${out.map((x) => amt(x.amount, x.asset_code)).join(" + ")} → vault ${short(exp.allFromAccountTo)} only`);
  }
  return { ok: true, why: bits.join("; ") };
}

export async function runProof(inp: ProofInput, onCheck: (c: ProofCheck) => void = () => {}): Promise<ProofCheck[]> {
  const f = inp.fetch ?? fetch;
  const repo = inp.repo ?? "codemagician1949/lifeboat";
  const tag = inp.release ?? inp.deployments.release?.tag ?? "v0.1.0";
  const tagOf = (asset: string) => inp.deployments.release?.contracts?.[asset] ?? tag;
  const horizon = inp.horizonUrl ?? "https://horizon-testnet.stellar.org";
  const server = new rpc.Server(inp.rpcUrl ?? "https://soroban-testnet.stellar.org");
  const passphrase = inp.passphrase ?? "Test SDF Network ; September 2015";
  const d = inp.deployments;
  const out: ProofCheck[] = [];
  const add = (c: ProofCheck) => (out.push(c), onCheck(c));
  const attempt = async (group: string, claim: string, link: string | undefined, fn: () => Promise<string | { status: ProofStatus; evidence: string }>) => {
    try {
      const r = await fn();
      add(typeof r === "string" ? { group, claim, status: "pass", evidence: r, link } : { group, claim, link, ...r });
    } catch (e) {
      if (e instanceof GitHubRateLimited) add({ group, claim, status: "skip", evidence: e.message, link });
      else add({ group, claim, status: "fail", evidence: e instanceof Error ? e.message : String(e), link });
    }
  };
  const getJson = async (url: string) => {
    const r = await f(url);
    if (isGitHubRateLimit(url, r.status, r.headers)) throw new GitHubRateLimited(inp.rateLimitNote ?? "not checked (GitHub rate limit)");
    if (!r.ok) throw new Error(`${url} → HTTP ${r.status}`);
    return r.json() as Promise<any>;
  };

  // 1. Build: on-chain code == attested release.
  const rels = new Map<string, Promise<any>>();
  const digest = async (name: string, t: string): Promise<string | null> => {
    // A missing release reads as "no digest"; any other failure (rate limit, network) is reported as itself.
    if (!rels.has(t)) rels.set(t, getJson(`https://api.github.com/repos/${repo}/releases/tags/${t}`).catch((e: Error) => (/HTTP 404/.test(e.message) ? null : Promise.reject(e))));
    const rel = await rels.get(t);
    const a = (rel?.assets ?? []).find((x: { name: string }) => x.name === `${name}_${t}.wasm`);
    return a?.digest ? String(a.digest).replace(/^sha256:/, "") : null;
  };
  const contracts: [string, string, string][] = [
    ["The factory", d.factory, "lifeboat-factory"],
    ["The shared vault", d.vault, "lifeboat-vault"],
    ["The price guard", d.priceGuard, "price-guard"],
    ...(d.radar ? ([["The scam radar", d.radar, "scam-radar"]] as [string, string, string][]) : []),
    ["Mum's Lifeboat (demo)", inp.demo.account, "lifeboat-account"],
    ["The decoy (demo)", inp.demo.decoy, "lifeboat-account"],
  ];
  let factoryWasm: Awaited<ReturnType<typeof server.getContractWasmByContractId>> | null = null;
  for (const [label, id, asset] of contracts) {
    const t = tagOf(asset);
    await attempt("build", `${label} runs the exact Wasm published in the ${t} release (SHA-256 match)`, `${EXPERT}/contract/${id}`, async () => {
      const want = await digest(asset, t);
      if (!want) throw new Error(`release ${t} has no ${asset} digest on GitHub`);
      const wasm = await server.getContractWasmByContractId(id);
      if (id === d.factory) factoryWasm = wasm;
      const got = hex(await crypto.subtle.digest("SHA-256", new Uint8Array(wasm)));
      if (got !== want) throw new Error(`on-chain sha256 ${got.slice(0, 12)}… ≠ release ${want.slice(0, 12)}…`);
      return `sha256 ${got.slice(0, 16)}… = GitHub's digest of ${asset}_${t}.wasm`;
    });
  }

  // 2. Factory keeps no power over the accounts it deploys.
  await attempt("factory", "The factory has no admin, upgrade, pause or withdraw function", `${EXPERT}/contract/${d.factory}`, async () => {
    const wasm = factoryWasm ?? (await server.getContractWasmByContractId(d.factory));
    const fns = contract.Spec.fromWasm(wasm).funcs().map((x) => String((x as unknown as { name: unknown }).name));
    const bad = fns.filter((n) => /admin|upgrade|pause|withdraw|set_|owner|transfer|rescue|freeze/i.test(n));
    if (bad.length) throw new Error(`exposes ${bad.join(", ")}`);
    return `its whole interface: ${fns.filter((n) => !n.startsWith("__")).join(", ")}`;
  });

  // 3. Demo transactions, checked on Horizon.
  const who = { account: inp.demo.account, factory: d.factory, decoy: inp.demo.decoy, vault: inp.demo.vault };
  for (const e of demoExpectations(inp.demo, d.people)) {
    const scene = inp.demo.scenes.find((s) => e.match.test(s.scene));
    if (!scene?.tx) {
      add({ group: "demo", claim: e.claim, status: "fail", evidence: "scene missing from testnet-demo.json" });
      continue;
    }
    await attempt("demo", e.claim, `${EXPERT}/tx/${scene.tx}`, async () => {
      const ops = (await getJson(`${horizon}/transactions/${scene.tx}/operations?limit=10`))._embedded.records as HorizonOp[];
      const v = judgeOps(ops, e.expect, who, inp.demo.xlmUsd == null ? undefined : Number(inp.demo.xlmUsd));
      if (!v.ok) throw new Error(v.why);
      return v.why;
    });
  }

  // 3b. Deposit from another chain (Circle CCTP V2), checked on Horizon.
  if (inp.cctp?.ok) {
    const c = inp.cctp;
    await attempt("demo", `USDC sent from ${c.source} arrived in a Lifeboat through Circle CCTP`, `${EXPERT}/tx/${c.mintTx}`, async () => {
      const ops = (await getJson(`${horizon}/transactions/${c.mintTx}/operations?limit=10`))._embedded.records as HorizonOp[];
      const op = ops.find((o) => o.type === "invoke_host_function");
      if (!op?.transaction_successful) throw new Error("mint transaction failed or missing");
      const forwarder = "CA66Q2WFBND6V4UEB7RD4SAXSVIWMD6RA4X3U32ELVFGXV5PJK4T4VSZ";
      const hits = (op.asset_balance_changes ?? []).filter((x) => x.type === "transfer" && x.to === c.lifeboat && x.asset_code === "USDC");
      if (hits.length !== 1 || hits[0]!.from !== forwarder) throw new Error("no single USDC transfer from Circle's forwarder to the Lifeboat");
      if (Math.round(Number(hits[0]!.amount) * 1e7) !== Number(c.received)) throw new Error(`moved ${hits[0]!.amount}, recorded ${Number(c.received) / 1e7}`);
      return `Circle's forwarder ${short(forwarder)} → Lifeboat ${short(c.lifeboat)}: ${Number(hits[0]!.amount)} USDC; burn on ${c.source}: ${c.burnLink}`;
    });
  }

  // 4. Live contract state (read-only simulation; nothing is signed).
  const read = async (cid: string, fn: string, args: xdr.ScVal[] = []) => {
    const src = await server.getAccount(d.deployer).catch(() => new Account(d.deployer, "0"));
    const tx = new TransactionBuilder(src, { fee: "100", networkPassphrase: passphrase })
      .addOperation(Operation.invokeContractFunction({ contract: cid, function: fn, args }))
      .setTimeout(60)
      .build();
    return server.simulateTransaction(tx);
  };
  await attempt("live", "Mum's rescue destination on-chain is her vault", `${EXPERT}/contract/${inp.demo.account}`, async () => {
    const sim = await read(inp.demo.account, "config");
    if (rpc.Api.isSimulationError(sim)) throw new Error(sim.error);
    const cfg = scValToNative(sim.result!.retval) as { vault: string; guardians: unknown[] };
    if (cfg.vault !== inp.demo.vault) throw new Error(`config().vault is ${cfg.vault}`);
    return `config().vault = ${short(cfg.vault)}; ${cfg.guardians.length} guardian(s), each a SHA-256 of an ML-DSA-65 public key`;
  });
  await attempt("live", "Mum's vault keeps time by her Lifeboat: her account activity counts as activity for the vault's 180-day switch", `${EXPERT}/contract/${inp.demo.vault}`, async () => {
    const val = async (cid: string, fn: string) => {
      const sim = await read(cid, fn);
      if (rpc.Api.isSimulationError(sim)) throw new Error(`${fn}: ${sim.error.slice(0, 120)}`);
      return scValToNative(sim.result!.retval);
    };
    const linked = (await val(inp.demo.vault, "account")) as string | undefined;
    if (linked !== inp.demo.account) throw new Error(`vault.account() is ${linked ?? "none"}`);
    const acct = BigInt(((await val(inp.demo.account, "status")) as { last_owner_activity: bigint }).last_owner_activity);
    const own = BigInt((await val(inp.demo.vault, "own_activity")) as bigint);
    const last = BigInt((await val(inp.demo.vault, "last_activity")) as bigint);
    const want = acct > own ? acct : own;
    if (last !== want) throw new Error(`vault.last_activity() = ${last}, expected max(account ${acct}, own ${own})`);
    return `vault.account() = ${short(linked)}; last_activity() = ${last} = max(account's ${acct}, vault's own ${own})`;
  });
  const vetoed = inp.demo.scenes.findIndex((s) => /queued and waits/.test(s.scene)) >= 0 ? 1n : null;
  if (vetoed != null) {
    await attempt("live", "Anyone may call execute(), yet nobody can push the vetoed transfer through", `${EXPERT}/contract/${inp.demo.account}`, async () => {
      const t = await read(inp.demo.account, "get_transfer", [nativeToScVal(vetoed, { type: "u64" })]);
      if (rpc.Api.isSimulationError(t)) throw new Error(t.error);
      const tr = scValToNative(t.result!.retval) as { status: unknown; to: string } | undefined;
      const status = Array.isArray(tr?.status) ? String(tr!.status[0]) : String(tr?.status);
      if (status !== "Vetoed") throw new Error(`transfer #1 status is ${status}`);
      const sim = await read(inp.demo.account, "execute", [nativeToScVal(vetoed, { type: "u64" })]);
      if (!rpc.Api.isSimulationError(sim)) throw new Error("execute(1) would succeed!");
      if (!/#41\b/.test(sim.error)) throw new Error(`refused, but not with NotPending: ${sim.error.slice(0, 120)}`);
      return `transfer #1 → ${short(tr!.to)} is Vetoed; execute(1) is refused with Error(Contract, #41) NotPending`;
    });
  }

  // 4b. Anonymous scam reports: the radar verifies a real zero-knowledge proof.
  if (inp.zk && d.radar && inp.zk.radar === d.radar) {
    const z = inp.zk.proof;
    const b = (h: string) => nativeToScVal(Uint8Array.from(h.match(/../g)!.map((x) => parseInt(x, 16))), { type: "bytes" });
    const zargs = (target: string) => [
      nativeToScVal(Address.fromString(target), { type: "address" }),
      nativeToScVal(z.depth, { type: "u32" }),
      b(z.root),
      b(z.nullifier),
      b(z.a),
      b(z.b),
      b(z.c),
    ];
    await attempt("live", "The scam radar checks a real zero-knowledge proof, bound to the address it reports", inp.zk.verifyTx, async () => {
      const yes = await read(d.radar!, "verify_anon", zargs(z.target));
      const no = await read(d.radar!, "verify_anon", zargs(z.other));
      if (rpc.Api.isSimulationError(yes) || rpc.Api.isSimulationError(no)) throw new Error("verify_anon failed in simulation");
      if (scValToNative(yes.result!.retval) !== true) throw new Error("the Semaphore proof was rejected");
      if (scValToNative(no.result!.retval) !== false) throw new Error("the proof was accepted for another address!");
      return `verify_anon: Semaphore v4 Groth16 proof (BN254) for ${short(z.target)} → true; the same proof for ${short(z.other)} → false`;
    });
  }

  // 5. The live app uses these same contracts.
  if (inp.apiUrl) {
    await attempt("app", "The live API uses the attested factory and account code", `${inp.apiUrl}/config`, async () => {
      const c = await getJson(`${inp.apiUrl}/config`);
      const want = await digest("lifeboat-account", tagOf("lifeboat-account"));
      if (c.factory !== d.factory) throw new Error(`API factory ${c.factory} ≠ ${d.factory}`);
      if (want && c.accountWasm !== want) throw new Error(`API account wasm ${String(c.accountWasm).slice(0, 12)}… ≠ release`);
      return `factory ${short(c.factory)}; new Lifeboats get account wasm ${String(c.accountWasm).slice(0, 16)}…`;
    });
  }

  // 6. CI on main.
  await attempt("ci", "CI on main passes (fmt, clippy, 160 Rust tests, TS tests, Kani)", `https://github.com/${repo}/actions`, async () => {
    const runs = await getJson(`https://api.github.com/repos/${repo}/actions/runs?branch=main&per_page=10`);
    const done = (runs.workflow_runs as { name: string; status: string; conclusion: string; html_url: string; head_sha: string }[]).find(
      (r) => r.name.toLowerCase() === "ci" && r.status === "completed",
    );
    if (!done) return { status: "skip", evidence: "no completed CI run found" };
    if (done.conclusion !== "success") throw new Error(`latest CI run: ${done.conclusion} (${done.html_url})`);
    return `latest completed run on ${done.head_sha.slice(0, 7)}: success`;
  });

  return out;
}
