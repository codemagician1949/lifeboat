/**
 * Anchors for a contract account: SEP-45 sign-in (web auth for C-addresses)
 * and SEP-24 interactive deposit / withdrawal (naira top-up and cash-out).
 *
 * A cash-out is just a transfer from the Lifeboat to the anchor, so it goes
 * through the same policy: small ones are instant, big ones wait and can be
 * vetoed. The Lifeboat account allows `web_auth_verify` (the sign-in call
 * moves nothing).
 */
import { Address, authorizeEntry, xdr, scValToNative } from "@stellar/stellar-sdk";
import type { AccountSigner } from "./chain.ts";

export interface AnchorInfo {
  homeDomain: string;
  webAuth: string;
  webAuthContract: string;
  signingKey: string;
  sep24: string;
}

const tomlValue = (toml: string, k: string) => toml.match(new RegExp(`^\\s*${k}\\s*=\\s*"([^"]+)"`, "m"))?.[1];

export async function anchorInfo(homeDomain: string, f: typeof fetch = fetch): Promise<AnchorInfo> {
  const toml = await (await f(`https://${homeDomain}/.well-known/stellar.toml`)).text();
  const get = (k: string) => {
    const v = tomlValue(toml, k);
    if (!v) throw new Error(`${homeDomain} stellar.toml has no ${k}`);
    return v;
  };
  return {
    homeDomain,
    webAuth: get("WEB_AUTH_FOR_CONTRACTS_ENDPOINT"),
    webAuthContract: get("WEB_AUTH_CONTRACT_ID"),
    signingKey: get("SIGNING_KEY"),
    sep24: get("TRANSFER_SERVER_SEP0024"),
  };
}

/**
 * Checks a SEP-45 challenge (SEP-45 §"Verify"): every entry calls
 * `web_auth_verify` on the anchor's contract with identical args, no
 * sub-invocations, our account and the anchor's signing key. Throws if not.
 */
export function verifyChallenge(entries: xdr.SorobanAuthorizationEntry[], a: AnchorInfo, account: string) {
  let first: string | undefined;
  let mine = 0;
  let server = 0;
  for (const e of entries) {
    const inv = e.rootInvocation;
    if (inv.subInvocations.length) throw new Error("challenge has sub-invocations");
    const fn = inv.function;
    if (fn.type !== "sorobanAuthorizedFunctionTypeContractFn") throw new Error("challenge is not a contract call");
    const c = fn.contractFn;
    if (Address.fromScAddress(c.contractAddress).toString() !== a.webAuthContract) throw new Error("challenge targets the wrong contract");
    if (scValToNative(xdr.ScVal.scvSymbol(c.functionName)) !== "web_auth_verify") throw new Error("challenge calls the wrong function");
    const args = scValToNative(c.args[0]!) as Record<string, string>;
    const key = JSON.stringify(Object.entries(args).sort());
    if (first && key !== first) throw new Error("challenge entries disagree");
    first = key;
    if (args.account !== account) throw new Error("challenge is for another account");
    if (args.web_auth_domain_account !== a.signingKey) throw new Error("challenge not from the anchor's signing key");
    if (args.home_domain !== a.homeDomain) throw new Error("challenge for another home domain");
    if (e.credentials.type === "sorobanCredentialsAddress" || e.credentials.type === "sorobanCredentialsAddressV2") {
      const who = Address.fromScAddress(credAddress(e)).toString();
      if (who === account) mine++;
      if (who === a.signingKey) server++;
    }
  }
  if (mine !== 1 || server !== 1) throw new Error("challenge must have one entry for us and one signed by the anchor");
}

function credAddress(e: xdr.SorobanAuthorizationEntry): xdr.ScAddress {
  const c = e.credentials as unknown as Record<string, { address: xdr.ScAddress }>;
  return (c.address ?? c.addressV2 ?? Object.values(c).find((v) => v && typeof v === "object" && "address" in v))!.address;
}

/** SEP-45 sign-in for a Lifeboat (or any contract account). Returns the JWT. */
export async function sep45Token(
  a: AnchorInfo,
  account: string,
  signer: AccountSigner,
  latestLedger: number,
  passphrase: string,
  f: typeof fetch = fetch,
): Promise<string> {
  const r = await f(`${a.webAuth}?account=${account}&home_domain=${encodeURIComponent(a.homeDomain)}`);
  const ch = (await r.json()) as { authorization_entries?: string; network_passphrase?: string; error?: string };
  if (!r.ok || !ch.authorization_entries) throw new Error(`SEP-45 challenge: ${ch.error ?? r.status}`);
  if (ch.network_passphrase && ch.network_passphrase !== passphrase) throw new Error("anchor is on another network");
  const entries = xdr.decodeArray(xdr.SorobanAuthorizationEntry, ch.authorization_entries, "base64");
  verifyChallenge(entries, a, account);
  const signed: xdr.SorobanAuthorizationEntry[] = [];
  for (const e of entries) {
    const isMine =
      (e.credentials.type === "sorobanCredentialsAddress" || e.credentials.type === "sorobanCredentialsAddressV2") &&
      Address.fromScAddress(credAddress(e)).toString() === account;
    signed.push(
      isMine
        ? await authorizeEntry(e, async (_p, payload) => ({ signatureScVal: await signer.sign(payload), address: account }), latestLedger + 60, passphrase, account)
        : e,
    );
  }
  const body = JSON.stringify({ authorization_entries: xdr.encodeArray(xdr.SorobanAuthorizationEntry, signed, "base64") });
  const t = await f(a.webAuth, { method: "POST", headers: { "content-type": "application/json" }, body });
  const tj = (await t.json()) as { token?: string; error?: string };
  if (!t.ok || !tj.token) throw new Error(`SEP-45 token: ${tj.error ?? t.status}`);
  return tj.token;
}

export interface Sep24Tx {
  id: string;
  kind: "deposit" | "withdrawal";
  status: string;
  amount_in?: string;
  amount_out?: string;
  withdraw_anchor_account?: string;
  withdraw_memo?: string;
  withdraw_memo_type?: string;
  more_info_url?: string;
  stellar_transaction_id?: string;
  message?: string;
}

/** SEP-24 interactive flow. `kind` is "deposit" (top-up) or "withdraw" (cash-out). */
export async function sep24Start(
  a: AnchorInfo,
  jwt: string,
  kind: "deposit" | "withdraw",
  assetCode: string,
  account: string,
  amount?: string,
  f: typeof fetch = fetch,
): Promise<{ url: string; id: string }> {
  const body: Record<string, string> = { asset_code: assetCode, account };
  if (amount) body.amount = amount;
  const r = await f(`${a.sep24}/transactions/${kind}/interactive`, {
    method: "POST",
    headers: { "content-type": "application/json", authorization: `Bearer ${jwt}` },
    body: JSON.stringify(body),
  });
  const j = (await r.json()) as { url?: string; id?: string; error?: string };
  if (!r.ok || !j.url || !j.id) throw new Error(`SEP-24 ${kind}: ${j.error ?? r.status}`);
  return { url: j.url, id: j.id };
}

export async function sep24Status(a: AnchorInfo, jwt: string, id: string, f: typeof fetch = fetch): Promise<Sep24Tx> {
  const r = await f(`${a.sep24}/transaction?id=${encodeURIComponent(id)}`, { headers: { authorization: `Bearer ${jwt}` } });
  const j = (await r.json()) as { transaction?: Sep24Tx; error?: string };
  if (!r.ok || !j.transaction) throw new Error(`SEP-24 status: ${j.error ?? r.status}`);
  return j.transaction;
}
