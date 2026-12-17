/**
 * Money in and out:
 *  - Cash out to a bank account through a SEP-24 anchor (SEP-45 sign-in for
 *    the contract account). A cash-out is just a transfer: small ones go now,
 *    big ones wait and a guardian can veto them.
 *  - Top up from a bank (SEP-24 deposit to the Lifeboat's C-address).
 *  - Deposit USDC from another chain (Circle CCTP V2 → Stellar forwarder).
 */
import { useEffect, useRef, useState } from "react";
import { AnimatePresence, motion } from "framer-motion";
import { ArrowDownToLine, Banknote, Check, Clock, ExternalLink, Globe2, Landmark, Loader2, PackageOpen, Wallet as WalletIcon } from "lucide-react";
import { toast } from "sonner";
import { Account, MuxedAccount } from "@stellar/stellar-sdk";
import {
  CCTP_TESTNET,
  anchorInfo,
  depositForBurnWithHookData,
  erc20AllowanceData,
  erc20ApproveData,
  erc20BalanceOfData,
  fastFee,
  isDepositTo,
  mintAndForward,
  ownerSigner,
  parseCctpMessage,
  sep24Start,
  sep24Status,
  sep45Token,
  waitForAttestation,
  type AnchorInfo,
  type Sep24Tx,
} from "@lifeboat/sdk";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Drawer, DrawerContent, DrawerDescription, DrawerHeader, DrawerTitle } from "@/components/ui/drawer";
import { client, env, type Session, type Snapshot } from "@/lib/lifeboat";
import { explorer, ngn, short, usd, usd7 } from "@/lib/format";
import { friendlyError } from "@/lib/errors";
import { addLocal } from "@/pages/Wallet";
import { cn } from "@/lib/utils";

export const ANCHOR_DOMAIN = (import.meta.env.VITE_ANCHOR_DOMAIN as string | undefined) ?? "testanchor.stellar.org";

const sheet = "glass mx-auto max-w-md select-text border-white/10 bg-[oklch(0.19_0.035_245/0.92)]";

function Steps({ steps, at }: { steps: string[]; at: number }) {
  return (
    <ol className="mt-5 space-y-2.5">
      {steps.map((s, i) => (
        <li key={s} className={cn("flex items-center gap-3 text-sm", i > at && "text-muted-foreground/60")}>
          <span className={cn("grid size-6 shrink-0 place-items-center rounded-full text-[11px] ring-1", i < at ? "bg-safe/15 text-safe ring-safe/40" : i === at ? "bg-wait/15 text-wait ring-wait/40" : "ring-white/15")}>
            {i < at ? <Check className="size-3.5" /> : i === at ? <Loader2 className="size-3.5 animate-spin" /> : i + 1}
          </span>
          {s}
        </li>
      ))}
    </ol>
  );
}

let jwtCache: { account: string; jwt: string; exp: number } | null = null;
async function signIn(session: Session, a: AnchorInfo) {
  if (jwtCache?.account === session.account && jwtCache.exp > Date.now() / 1000 + 60) return jwtCache.jwt;
  const { chain } = await env();
  const jwt = await sep45Token(a, session.account, ownerSigner(session.account, session.owner), await chain.latestLedger(), chain.passphrase);
  const exp = JSON.parse(atob(jwt.split(".")[1]!.replace(/-/g, "+").replace(/_/g, "/"))).exp as number;
  jwtCache = { account: session.account, jwt, exp };
  return jwt;
}

async function poll(a: AnchorInfo, jwt: string, id: string, want: string[], stop: () => boolean, onTick?: (t: Sep24Tx) => void, timeoutMs = Infinity) {
  const until = Date.now() + timeoutMs;
  for (;;) {
    if (stop()) throw new Error("cancelled");
    if (Date.now() > until) throw new Error("timeout");
    const t = await sep24Status(a, jwt, id).catch(() => null);
    if (t) {
      onTick?.(t);
      if (want.includes(t.status)) return t;
      if (t.status === "error" || t.status === "expired" || t.status === "refunded") throw new Error(`The anchor reports "${t.status}"${t.message ? `: ${t.message}` : ""}`);
    }
    await new Promise((r) => setTimeout(r, 3000));
  }
}

/** Pre-opens a popup in the click handler (so blockers allow it), navigated once the anchor URL is known. */
function popup() {
  const w = window.open("", "lifeboat-anchor", "width=460,height=720");
  w?.document.write('<p style="font:16px system-ui;padding:24px;color:#555">Connecting to the anchor…</p>');
  return w;
}

// ---- Cash out ----------------------------------------------------------------------------

export function CashOutSheet({ open, onOpenChange, session, snap, onDone }: { open: boolean; onOpenChange: (o: boolean) => void; session: Session; snap?: Snapshot; onDone: () => void }) {
  const [amount, setAmount] = useState("5");
  const [at, setAt] = useState(-1);
  const [result, setResult] = useState<{ kind: "sent" | "queued"; hash: string; id?: string; usd: number } | null>(null);
  const cancelled = useRef(false);
  useEffect(() => {
    if (!open) {
      cancelled.current = true;
      setAt(-1);
      setResult(null);
    } else cancelled.current = false;
  }, [open]);

  const xlmAmt = Number(amount);
  const usdAmt = snap?.priceUsd ? xlmAmt * snap.priceUsd : null;
  const left = usd7(snap?.status.instant_left) ?? 0;
  const instant = usdAmt != null && usdAmt <= left;

  const go = async () => {
    const w = popup();
    try {
      setAt(0);
      const a = await anchorInfo(ANCHOR_DOMAIN);
      const jwt = await signIn(session, a);
      setAt(1);
      const s = await sep24Start(a, jwt, "withdraw", "native", session.account, String(xlmAmt));
      if (w) w.location.href = s.url;
      else window.open(s.url, "_blank");
      const t = await poll(a, jwt, s.id, ["pending_user_transfer_start"], () => cancelled.current);
      w?.close();
      setAt(2);
      const mux = new MuxedAccount(new Account(t.withdraw_anchor_account!, "0"), t.withdraw_memo!).accountId();
      const stroops = BigInt(Math.round(Number(t.amount_in) * 1e7));
      const { cfg } = await env();
      const c = await client(session.account);
      const sim = await c.simulateTransfer(session.owner, cfg.assets.XLM, mux, stroops);
      if (sim.instant) {
        const r = await c.transfer(session.owner, cfg.assets.XLM, mux, stroops);
        addLocal(session.account, { hash: r.hash, kind: "sent", to: t.withdraw_anchor_account!, usd: usdAmt ?? 0, at: new Date().toISOString() });
        setAt(3);
        // The payment is final on-chain at this point. Give the anchor up to
        // 45s to acknowledge it, but never hold the receipt hostage to the
        // anchor's bookkeeping (its status page still shows the progress).
        await poll(a, jwt, s.id, ["completed", "pending_external", "pending_anchor", "pending_stellar"], () => cancelled.current, undefined, 45_000).catch(() => null);
        setResult({ kind: "sent", hash: r.hash, usd: usdAmt ?? 0 });
      } else {
        const r = await c.queue(session.owner, cfg.assets.XLM, mux, stroops);
        setResult({ kind: "queued", hash: r.hash, id: String(r.returnValue), usd: usdAmt ?? 0 });
      }
      setAt(4);
      onDone();
    } catch (e) {
      w?.close();
      if ((e as Error).message !== "cancelled") toast.error(friendlyError(e));
      setAt(-1);
    }
  };

  return (
    <Drawer open={open} onOpenChange={onOpenChange}>
      <DrawerContent className={sheet}>
        <div className="mx-auto mt-3 h-1.5 w-12 rounded-full bg-white/20" />
        <div className="px-6 pb-8">
          <DrawerHeader className="px-0 text-left">
            <DrawerTitle className="flex items-center gap-2 font-display text-3xl font-normal">
              <Landmark className="size-6 text-safe" /> Cash out to bank
            </DrawerTitle>
            <DrawerDescription>
              Through a Stellar anchor (SEP-24). A cash-out is just a transfer: small ones go now, big ones wait and your guardian can stop them.
            </DrawerDescription>
          </DrawerHeader>
          <AnimatePresence mode="wait">
            {result ? (
              <motion.div key="done" initial={{ opacity: 0, scale: 0.96 }} animate={{ opacity: 1, scale: 1 }} className="flex flex-col items-center pt-2 text-center">
                <div className={cn("grid size-16 place-items-center rounded-full ring-1", result.kind === "sent" ? "bg-safe/15 text-safe ring-safe/40" : "bg-wait/15 text-wait ring-wait/40")}>
                  {result.kind === "sent" ? <Check className="size-8" /> : <Clock className="size-8" />}
                </div>
                <div className="mt-4 font-display text-2xl">{result.kind === "sent" ? "Paid to the anchor" : `Waiting · #${result.id}`}</div>
                <p className="mt-2 text-sm text-muted-foreground">
                  {result.kind === "sent"
                    ? `${usd(result.usd)} (≈ ${ngn(result.usd)}) is on its way to your bank.`
                    : `Over today's instant limit, so it waits. Your guardian has been alerted and can veto it; the anchor's memo is kept, so it still reaches the right withdrawal.`}
                </p>
                <a href={explorer(result.hash)} target="_blank" rel="noreferrer" className="mt-3 flex items-center gap-1.5 text-sm text-safe">
                  View on explorer <ExternalLink className="size-3.5" />
                </a>
                <Button className="mt-6 h-12 w-full rounded-2xl" onClick={() => onOpenChange(false)}>Done</Button>
              </motion.div>
            ) : (
              <motion.div key="form" initial={{ opacity: 0 }} animate={{ opacity: 1 }}>
                <label className="text-xs text-muted-foreground">Amount (XLM · the test anchor accepts 1–10)</label>
                <Input inputMode="decimal" value={amount} onChange={(e) => setAmount(e.target.value.replace(/[^0-9.]/g, ""))} className="mt-1.5 h-14 rounded-xl font-display text-3xl tabular" />
                <div className="mt-2 flex justify-between text-xs text-muted-foreground">
                  <span>{usdAmt != null && `≈ ${usd(usdAmt)} · ${ngn(usdAmt)}`}</span>
                  {usdAmt != null && <span className={instant ? "text-safe" : "text-wait"}>{instant ? "Goes now" : "Will wait"}</span>}
                </div>
                {at >= 0 && <Steps steps={["Sign in to the anchor with your passkey", "Fill in your bank details (anchor window)", "Pay the anchor from your Lifeboat", "Anchor confirms"]} at={at} />}
                <Button className="mt-6 h-12 w-full rounded-2xl" disabled={at >= 0 || !(xlmAmt >= 1 && xlmAmt <= 10) || snap?.status.frozen} onClick={go}>
                  {at >= 0 ? <Loader2 className="animate-spin" /> : <Banknote />} Cash out
                </Button>
                <p className="mt-3 text-center text-[11px] text-muted-foreground">
                  Testnet: SDF's test anchor ({ANCHOR_DOMAIN}) pays out in test USD. A naira anchor uses the same SEP-24 flow.
                </p>
              </motion.div>
            )}
          </AnimatePresence>
        </div>
      </DrawerContent>
    </Drawer>
  );
}

// ---- Top up -------------------------------------------------------------------------------

export function TopUpSheet({ open, onOpenChange, session, onDone }: { open: boolean; onOpenChange: (o: boolean) => void; session: Session; onDone: () => void }) {
  const [amount, setAmount] = useState("5");
  const [at, setAt] = useState(-1);
  const [done, setDone] = useState<Sep24Tx | null>(null);
  const cancelled = useRef(false);
  useEffect(() => {
    if (!open) {
      cancelled.current = true;
      setAt(-1);
      setDone(null);
    } else cancelled.current = false;
  }, [open]);

  const go = async () => {
    const w = popup();
    try {
      setAt(0);
      const a = await anchorInfo(ANCHOR_DOMAIN);
      const jwt = await signIn(session, a);
      setAt(1);
      const s = await sep24Start(a, jwt, "deposit", "native", session.account, amount);
      if (w) w.location.href = s.url;
      else window.open(s.url, "_blank");
      const t = await poll(a, jwt, s.id, ["pending_anchor", "pending_stellar", "completed"], () => cancelled.current);
      w?.close();
      setAt(2);
      const fin = t.status === "completed" ? t : await poll(a, jwt, s.id, ["completed"], () => cancelled.current);
      setDone(fin);
      setAt(3);
      onDone();
    } catch (e) {
      w?.close();
      if ((e as Error).message !== "cancelled") toast.error(friendlyError(e));
      setAt(-1);
    }
  };

  return (
    <Drawer open={open} onOpenChange={onOpenChange}>
      <DrawerContent className={sheet}>
        <div className="mx-auto mt-3 h-1.5 w-12 rounded-full bg-white/20" />
        <div className="px-6 pb-8">
          <DrawerHeader className="px-0 text-left">
            <DrawerTitle className="flex items-center gap-2 font-display text-3xl font-normal">
              <ArrowDownToLine className="size-6 text-safe" /> Top up from bank
            </DrawerTitle>
            <DrawerDescription>Pay the anchor from your bank; it sends the money straight to your Lifeboat.</DrawerDescription>
          </DrawerHeader>
          {done ? (
            <div className="flex flex-col items-center pt-2 text-center">
              <div className="grid size-16 place-items-center rounded-full bg-safe/15 text-safe ring-1 ring-safe/40">
                <Check className="size-8" />
              </div>
              <div className="mt-4 font-display text-2xl">Arrived</div>
              <p className="mt-2 text-sm text-muted-foreground">{done.amount_out ?? amount} XLM landed in your Lifeboat.</p>
              {done.stellar_transaction_id && (
                <a href={explorer(done.stellar_transaction_id)} target="_blank" rel="noreferrer" className="mt-3 flex items-center gap-1.5 text-sm text-safe">
                  View on explorer <ExternalLink className="size-3.5" />
                </a>
              )}
              <Button className="mt-6 h-12 w-full rounded-2xl" onClick={() => onOpenChange(false)}>Done</Button>
            </div>
          ) : (
            <>
              <label className="text-xs text-muted-foreground">Amount (XLM · 1–10 on the test anchor)</label>
              <Input inputMode="decimal" value={amount} onChange={(e) => setAmount(e.target.value.replace(/[^0-9.]/g, ""))} className="mt-1.5 h-14 rounded-xl font-display text-3xl tabular" />
              {at >= 0 && <Steps steps={["Sign in to the anchor with your passkey", "Confirm the deposit (anchor window)", "Anchor sends to your Lifeboat"]} at={at} />}
              <Button className="mt-6 h-12 w-full rounded-2xl" disabled={at >= 0 || !(Number(amount) >= 1 && Number(amount) <= 10)} onClick={go}>
                {at >= 0 ? <Loader2 className="animate-spin" /> : <ArrowDownToLine />} Top up
              </Button>
            </>
          )}
        </div>
      </DrawerContent>
    </Drawer>
  );
}

// ---- Deposit from any chain (CCTP) -----------------------------------------------------------

type Eip1193 = { request: (a: { method: string; params?: unknown[] }) => Promise<any> };
const evm = () => (window as unknown as { ethereum?: Eip1193 }).ethereum;

async function receipt(eth: Eip1193, hash: string) {
  for (let i = 0; i < 120; i++) {
    const r = await eth.request({ method: "eth_getTransactionReceipt", params: [hash] });
    if (r) {
      if (r.status !== "0x1") throw new Error("Transaction reverted on the source chain");
      return r;
    }
    await new Promise((x) => setTimeout(x, 2000));
  }
  throw new Error("Timed out waiting for the source chain");
}

/** Kept in step with docs/STATUS.md: say plainly whether the full route has run on testnet. */
const CCTP_LIVE_NOTE: Record<"baseSepolia" | "ethSepolia", string> = {
  ethSepolia: "Verified on testnet (2026-12-17): 1 USDC from Ethereum Sepolia arrived through CCTP. See /proof.",
  baseSepolia: "Same code path as Ethereum Sepolia; the Base Sepolia route itself hasn't been run end to end yet.",
};

export function AnyChainSheet({ open, onOpenChange, session, onDone }: { open: boolean; onOpenChange: (o: boolean) => void; session: Session; onDone: () => void }) {
  const [srcKey, setSrcKey] = useState<"baseSepolia" | "ethSepolia">("ethSepolia");
  const src = CCTP_TESTNET.sources[srcKey];
  const [amount, setAmount] = useState("1");
  const [at, setAt] = useState(-1);
  const [from, setFrom] = useState<string | null>(null);
  const [bal, setBal] = useState<number | null>(null);
  const [done, setDone] = useState<{ burn: string; mint: string; got: number } | null>(null);
  const hasWallet = typeof window !== "undefined" && !!evm();

  const connect = async () => {
    const eth = evm()!;
    const [a] = (await eth.request({ method: "eth_requestAccounts" })) as string[];
    const chainHex = "0x" + src.chainId.toString(16);
    try {
      await eth.request({ method: "wallet_switchEthereumChain", params: [{ chainId: chainHex }] });
    } catch {
      await eth.request({
        method: "wallet_addEthereumChain",
        params: [{ chainId: chainHex, chainName: src.name, rpcUrls: [src.rpc], nativeCurrency: { name: "ETH", symbol: "ETH", decimals: 18 }, blockExplorerUrls: [src.explorer] }],
      });
    }
    setFrom(a!);
    const b = await eth.request({ method: "eth_call", params: [{ to: src.usdc, data: erc20BalanceOfData(a!) }, "latest"] });
    setBal(Number(BigInt(b)) / 1e6);
  };

  const go = async () => {
    const eth = evm()!;
    try {
      const amt = BigInt(Math.round(Number(amount) * 1e6));
      setAt(0);
      const allowance = BigInt(await eth.request({ method: "eth_call", params: [{ to: src.usdc, data: erc20AllowanceData(from!, src.tokenMessenger) }, "latest"] }));
      if (allowance < amt) {
        const h = await eth.request({ method: "eth_sendTransaction", params: [{ from, to: src.usdc, data: erc20ApproveData(src.tokenMessenger, amt) }] });
        await receipt(eth, h);
      }
      setAt(1);
      const maxFee = await fastFee(amt, src.domain);
      const burn = await eth.request({
        method: "eth_sendTransaction",
        params: [{ from, to: src.tokenMessenger, data: depositForBurnWithHookData({ amount: amt, recipient: session.account, source: src, maxFee, minFinality: 1000 }) }],
      });
      await receipt(eth, burn);
      setAt(2);
      const att = await waitForAttestation(src.domain, burn, { tries: 240, every: 4000 });
      const m = parseCctpMessage(att.message);
      if (!isDepositTo(m, session.account)) throw new Error("Attested message doesn't go to this Lifeboat");
      setAt(3);
      const { chain, relay } = await env();
      const r = await mintAndForward(chain, relay, att);
      setDone({ burn, mint: r.hash, got: Number(m.amount - m.feeExecuted) / 1e6 });
      setAt(4);
      onDone();
    } catch (e) {
      toast.error(friendlyError(e));
      setAt(-1);
    }
  };

  return (
    <Drawer open={open} onOpenChange={onOpenChange}>
      <DrawerContent className={sheet}>
        <div className="mx-auto mt-3 h-1.5 w-12 rounded-full bg-white/20" />
        <div className="px-6 pb-8">
          <DrawerHeader className="px-0 text-left">
            <DrawerTitle className="flex items-center gap-2 font-display text-3xl font-normal">
              <Globe2 className="size-6 text-safe" /> Deposit from any chain
            </DrawerTitle>
            <DrawerDescription>
              Tunde in London sends USDC from {src.name}; Circle CCTP burns it there and mints it straight into this Lifeboat. No bridge custody.
            </DrawerDescription>
          </DrawerHeader>
          {done ? (
            <div className="flex flex-col items-center pt-2 text-center">
              <div className="grid size-16 place-items-center rounded-full bg-safe/15 text-safe ring-1 ring-safe/40">
                <Check className="size-8" />
              </div>
              <div className="mt-4 font-display text-2xl">+{done.got} USDC arrived</div>
              <div className="mt-3 flex gap-4 text-sm">
                <a href={`${src.explorer}/tx/${done.burn}`} target="_blank" rel="noreferrer" className="flex items-center gap-1 text-safe">Burn <ExternalLink className="size-3.5" /></a>
                <a href={explorer(done.mint)} target="_blank" rel="noreferrer" className="flex items-center gap-1 text-safe">Mint <ExternalLink className="size-3.5" /></a>
              </div>
              <Button className="mt-6 h-12 w-full rounded-2xl" onClick={() => onOpenChange(false)}>Done</Button>
            </div>
          ) : (
            <>
              <div className="mb-3 grid grid-cols-2 gap-2" role="radiogroup" aria-label="Source chain">
                {(["baseSepolia", "ethSepolia"] as const).map((k) => (
                  <button
                    key={k}
                    role="radio"
                    aria-checked={srcKey === k}
                    disabled={!!from}
                    onClick={() => setSrcKey(k)}
                    className={`rounded-xl px-3 py-2.5 text-sm ring-1 transition ${srcKey === k ? "bg-safe/15 text-foreground ring-safe/50" : "text-muted-foreground ring-white/15"} disabled:opacity-60`}
                  >
                    {CCTP_TESTNET.sources[k].name}
                  </button>
                ))}
              </div>
              <div className="rounded-2xl bg-black/20 p-4 text-xs leading-relaxed text-muted-foreground">
                The sender's chain needs only this Lifeboat's address:
                <div className="mt-1 break-all font-mono text-[11px] text-foreground">{session.account}</div>
                <div className="mt-2">Route: {src.name} (domain {src.domain}) → Stellar (domain 27) via Circle's forwarder {short(CCTP_TESTNET.stellar.forwarder, 5)}. Minting is fee-sponsored.</div>
                <div className="mt-2 text-wait" data-testid="cctp-status">{CCTP_LIVE_NOTE[srcKey]}</div>
              </div>
              {!hasWallet ? (
                <p className="mt-4 text-sm text-muted-foreground">
                  Open this page in a browser with an EVM wallet (e.g. MetaMask) holding {src.name} USDC from{" "}
                  <a className="text-safe" href="https://faucet.circle.com" target="_blank" rel="noreferrer">faucet.circle.com</a>, or run <code className="font-mono">bun run cctp:e2e</code>.
                </p>
              ) : !from ? (
                <Button variant="outline" className="mt-5 h-12 w-full rounded-2xl" onClick={() => connect().catch((e) => toast.error(friendlyError(e)))}>
                  <WalletIcon /> Connect {src.name} wallet
                </Button>
              ) : (
                <>
                  <div className="mt-4 flex justify-between text-xs text-muted-foreground">
                    <span>From {short(from, 5)}</span>
                    <span>{bal == null ? "…" : `${bal} USDC`}</span>
                  </div>
                  <Input inputMode="decimal" value={amount} onChange={(e) => setAmount(e.target.value.replace(/[^0-9.]/g, ""))} className="mt-1.5 h-14 rounded-xl font-display text-3xl tabular" />
                  {at >= 0 && <Steps steps={["Approve USDC", `Burn on ${src.name}`, "Circle attests (about a minute)", "Mint into your Lifeboat"]} at={at} />}
                  <Button className="mt-6 h-12 w-full rounded-2xl" disabled={at >= 0 || !(Number(amount) > 0) || (bal != null && Number(amount) > bal)} onClick={go}>
                    {at >= 0 ? <Loader2 className="animate-spin" /> : <Globe2 />} Send {amount || 0} USDC to this Lifeboat
                  </Button>
                </>
              )}
            </>
          )}
        </div>
      </DrawerContent>
    </Drawer>
  );
}

export const MONEY_ACTIONS = [
  { k: "cashout", icon: Landmark, l: "Cash out" },
  { k: "topup", icon: ArrowDownToLine, l: "Top up" },
  { k: "anychain", icon: Globe2, l: "Any chain" },
  { k: "movein", icon: PackageOpen, l: "Move in" },
] as const;
