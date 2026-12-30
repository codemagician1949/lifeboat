/**
 * "Move your existing wallet in": sweep an ordinary Stellar wallet (G…) into
 * this Lifeboat. A G-account's key can always move its money, so it can't be
 * protected in place; once the money sits in the Lifeboat, the policy guards it.
 *
 * Two ways to sign, and the key never reaches our servers:
 *  - Freighter: the key stays in the extension; it signs each transfer.
 *  - A secret key or recovery phrase (SEP-5), typed here: it signs in this
 *    tab's memory and is dropped when the sheet closes. Never saved or sent.
 */
import { useEffect, useRef, useState } from "react";
import { ArrowRight, Check, ExternalLink, KeyRound, Loader2, PackageOpen, ShieldAlert, Wallet as WalletIcon } from "lucide-react";
import { toast } from "sonner";
import type { Keypair } from "@stellar/stellar-sdk";
import { buildSweepTx, fromStroops, planSweep, signWithKey, sweepAssets, walletKeyFrom, type SweepLine } from "@lifeboat/sdk";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Drawer, DrawerContent, DrawerDescription, DrawerHeader, DrawerTitle } from "@/components/ui/drawer";
import { env, type Session } from "@/lib/lifeboat";
import { explorer, short } from "@/lib/format";
import { friendlyError } from "@/lib/errors";
import { cn } from "@/lib/utils";

const sheet = "glass mx-auto max-w-md select-text border-white/10 bg-[oklch(0.19_0.035_245/0.92)]";

type Source = { kind: "freighter" | "key"; address: string };

async function freighter() {
  const api = await import("@stellar/freighter-api");
  return api;
}

export function MoveInSheet({ open, onOpenChange, session, onDone }: { open: boolean; onOpenChange: (o: boolean) => void; session: Session; onDone: () => void }) {
  const [mode, setMode] = useState<"pick" | "key">("pick");
  const [secret, setSecret] = useState("");
  const [index, setIndex] = useState("0");
  const [src, setSrc] = useState<Source | null>(null);
  const [plan, setPlan] = useState<SweepLine[] | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [done, setDone] = useState<{ code: string; amount: string; hash: string }[] | null>(null);
  const [hasFreighter, setHasFreighter] = useState<boolean | null>(null);
  const keyRef = useRef<Keypair | null>(null);

  // Forget everything (above all the key) whenever the sheet closes.
  useEffect(() => {
    if (open) {
      void freighter()
        .then((f) => f.isConnected())
        .then((r) => setHasFreighter(!!r.isConnected))
        .catch(() => setHasFreighter(false));
      return;
    }
    keyRef.current = null;
    setSecret("");
    setIndex("0");
    setMode("pick");
    setSrc(null);
    setPlan(null);
    setBusy(null);
    setDone(null);
  }, [open]);

  const loadPlan = async (address: string) => {
    const { chain, cfg } = await env();
    setPlan(await planSweep(chain, address, sweepAssets(cfg.passphrase, cfg.assets)));
  };

  const connectFreighter = async () => {
    setBusy("Connecting to Freighter…");
    try {
      const f = await freighter();
      const { cfg } = await env();
      const acc = await f.requestAccess();
      if (acc.error || !acc.address) throw new Error(acc.error?.message ?? "Freighter didn't share an address");
      const net = await f.getNetworkDetails();
      if (net.networkPassphrase !== cfg.passphrase) throw new Error("Switch Freighter to Testnet, then try again");
      setSrc({ kind: "freighter", address: acc.address });
      await loadPlan(acc.address);
    } catch (e) {
      toast.error(friendlyError(e));
      setSrc(null);
    } finally {
      setBusy(null);
    }
  };

  const useKey = async () => {
    setBusy("Reading your wallet…");
    try {
      const kp = walletKeyFrom(secret, Math.max(0, Math.floor(Number(index) || 0)));
      keyRef.current = kp;
      setSecret(""); // the key now lives only in memory
      setSrc({ kind: "key", address: kp.publicKey() });
      await loadPlan(kp.publicKey());
    } catch (e) {
      toast.error(friendlyError(e));
      keyRef.current = null;
      setSrc(null);
    } finally {
      setBusy(null);
    }
  };

  const move = async () => {
    if (!src || !plan) return;
    const { chain } = await env();
    const sent: { code: string; amount: string; hash: string }[] = [];
    try {
      for (const line of plan.filter((l) => l.send > 0n)) {
        setBusy(`Moving ${fromStroops(line.send)} ${line.code}…`);
        const unsigned = await buildSweepTx(chain, src.address, session.account, line.sac, line.send);
        let signed: string;
        if (src.kind === "freighter") {
          const r = await (await freighter()).signTransaction(unsigned, { networkPassphrase: chain.passphrase, address: src.address });
          if (r.error || !r.signedTxXdr) throw new Error(r.error?.message ?? "Freighter didn't sign");
          signed = r.signedTxXdr;
        } else {
          signed = signWithKey(unsigned, keyRef.current!, chain.passphrase);
        }
        const res = await chain.submitXdr(signed, `move ${line.code}`);
        sent.push({ code: line.code, amount: fromStroops(line.send), hash: res.hash });
      }
      keyRef.current = null;
      setDone(sent);
      onDone();
    } catch (e) {
      toast.error(friendlyError(e));
      if (sent.length) setDone(sent);
    } finally {
      setBusy(null);
    }
  };

  const movable = plan?.filter((l) => l.send > 0n) ?? [];

  return (
    <Drawer open={open} onOpenChange={onOpenChange}>
      <DrawerContent className={sheet}>
        <div className="mx-auto mt-3 h-1.5 w-12 rounded-full bg-white/20" />
        <div className="px-6 pb-8">
          <DrawerHeader className="px-0 text-left">
            <DrawerTitle className="flex items-center gap-2 font-display text-3xl font-normal">
              <PackageOpen className="size-6 text-safe" /> Move your wallet in
            </DrawerTitle>
            <DrawerDescription>
              An ordinary Stellar wallet can't get an undo button: its key can always move the money. So we move the money into your Lifeboat, where big transfers wait and your guardian can stop them.
            </DrawerDescription>
          </DrawerHeader>

          {done ? (
            <div className="flex flex-col items-center pt-2 text-center" data-testid="movein-done">
              <div className="grid size-16 place-items-center rounded-full bg-safe/15 text-safe ring-1 ring-safe/40">
                <Check className="size-8" />
              </div>
              <div className="mt-4 font-display text-2xl">{done.length ? "Your money is in the Lifeboat" : "Nothing moved"}</div>
              <ul className="mt-3 space-y-1.5 text-sm">
                {done.map((d) => (
                  <li key={d.hash}>
                    <a href={explorer(d.hash)} target="_blank" rel="noreferrer" className="inline-flex items-center gap-1 text-safe">
                      +{d.amount} {d.code} <ExternalLink className="size-3.5" />
                    </a>
                  </li>
                ))}
              </ul>
              <p className="mt-4 text-xs text-muted-foreground">
                Before, one key could move all of it in seconds. Now big sends wait for your guardian, and your guardian's key, the one that can rescue it, is post-quantum (ML-DSA-65).
              </p>
              <p className="mt-2 text-xs text-muted-foreground">
                From now on, give people your Lifeboat address. Money sent to the old address later isn't protected until you move it in again.
              </p>
              <Button className="mt-6 h-12 w-full rounded-2xl" onClick={() => onOpenChange(false)}>Done</Button>
            </div>
          ) : src && plan ? (
            <>
              <div className="rounded-2xl bg-black/20 p-4 text-sm">
                <div className="flex items-center justify-between text-xs text-muted-foreground">
                  <span>From {short(src.address, 5)} {src.kind === "freighter" ? "(Freighter)" : "(key in memory only)"}</span>
                  <ArrowRight className="size-3.5" />
                  <span>Lifeboat {short(session.account, 4)}</span>
                </div>
                <ul className="mt-3 space-y-2" data-testid="movein-plan">
                  {plan.map((l) => (
                    <li key={l.code}>
                      <div className="flex justify-between">
                        <span>{l.code}</span>
                        <span className={cn("tabular", l.send === 0n && "text-muted-foreground")}>{l.send > 0n ? `${fromStroops(l.send)} moves` : "nothing to move"}</span>
                      </div>
                      {l.note && <div className="text-[11px] text-muted-foreground">{l.note}</div>}
                    </li>
                  ))}
                </ul>
              </div>
              <p className="mt-3 text-xs text-muted-foreground">
                {movable.length > 1 ? `${movable.length} transfers, one per asset` : "One transfer"}, signed by {src.kind === "freighter" ? "Freighter" : "the key you entered"}. The old wallet pays its own small fee. Money coming in is never held up: only money going out waits.
              </p>
              <Button className="mt-5 h-12 w-full rounded-2xl" disabled={!!busy || movable.length === 0} onClick={move}>
                {busy ? <Loader2 className="animate-spin" /> : <PackageOpen />} {busy ?? (movable.length ? "Move it into my Lifeboat" : "Nothing to move")}
              </Button>
            </>
          ) : mode === "key" ? (
            <>
              <div className="flex gap-2 rounded-2xl bg-wait/10 p-3 text-xs text-wait ring-1 ring-wait/30">
                <ShieldAlert className="size-4 shrink-0" />
                <span>
                  Testnet only: use a test wallet's key here. It signs in this page's memory, is never saved, and is dropped when you close this sheet. This page can only talk to Stellar testnet and Lifeboat's servers (its security policy blocks the rest), and our browser test checks every request for your phrase. For a real wallet, use Freighter so the key never leaves it.
                </span>
              </div>
              <label className="mt-4 block text-xs text-muted-foreground" htmlFor="movein-secret">Secret key (S…) or 12/24-word recovery phrase</label>
              <textarea
                id="movein-secret"
                value={secret}
                onChange={(e) => setSecret(e.target.value)}
                autoComplete="off"
                autoCorrect="off"
                autoCapitalize="off"
                spellCheck={false}
                rows={3}
                className="mt-1.5 w-full rounded-xl bg-white/5 p-3 font-mono text-sm ring-1 ring-white/10 outline-none focus:ring-safe/50"
              />
              {/\s/.test(secret.trim()) && (
                <div className="mt-3 flex items-center gap-3 text-xs text-muted-foreground">
                  <label htmlFor="movein-index">Account number in this phrase</label>
                  <Input id="movein-index" inputMode="numeric" value={index} onChange={(e) => setIndex(e.target.value.replace(/\D/g, ""))} className="h-9 w-20 rounded-lg" />
                </div>
              )}
              <Button className="mt-5 h-12 w-full rounded-2xl" disabled={!!busy || !secret.trim()} onClick={useKey}>
                {busy ? <Loader2 className="animate-spin" /> : <KeyRound />} {busy ?? "Check this wallet"}
              </Button>
              <button className="mt-3 w-full text-center text-xs text-muted-foreground underline underline-offset-2" onClick={() => { setSecret(""); setMode("pick"); }}>
                Back
              </button>
            </>
          ) : (
            <div className="space-y-3">
              <button
                onClick={connectFreighter}
                disabled={!!busy || hasFreighter === false}
                className="glass flex w-full items-center gap-3 rounded-2xl p-4 text-left disabled:opacity-60"
              >
                {busy ? <Loader2 className="size-6 animate-spin text-safe" /> : <WalletIcon className="size-6 text-safe" />}
                <div>
                  <div className="text-sm font-medium">Freighter</div>
                  <div className="text-xs text-muted-foreground">
                    {hasFreighter === false ? "Not found in this browser. Install the Freighter extension, set it to Testnet." : "Your key stays in Freighter. It asks you to approve each transfer."}
                  </div>
                </div>
              </button>
              <button onClick={() => setMode("key")} className="glass flex w-full items-center gap-3 rounded-2xl p-4 text-left">
                <KeyRound className="size-6 text-wait" />
                <div>
                  <div className="text-sm font-medium">Secret key or recovery phrase</div>
                  <div className="text-xs text-muted-foreground">For LOBSTR, xBull or any other Stellar wallet (test wallets only here).</div>
                </div>
              </button>
              <p className="pt-1 text-xs text-muted-foreground">
                Worried your old phrase was seen or stolen? Moving the money is the right fix: once it's in the Lifeboat, the old phrase can't touch it.
              </p>
            </div>
          )}
        </div>
      </DrawerContent>
    </Drawer>
  );
}
