import { useEffect, useMemo, useState } from "react";
import { AnimatePresence, motion } from "framer-motion";
import { Check, Clock, Copy, ExternalLink, Fingerprint, Loader2, Radar, Snowflake, Zap } from "lucide-react";
import { QRCodeSVG } from "qrcode.react";
import { toast } from "sonner";
import { depositAddress } from "@lifeboat/sdk";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Drawer, DrawerContent, DrawerDescription, DrawerHeader, DrawerTitle } from "@/components/ui/drawer";
import { API, client, env, xlmFor, type Session, type Snapshot } from "@/lib/lifeboat";
import { explorer, ngn, short, usd, usd7 } from "@/lib/format";
import { friendlyError } from "@/lib/errors";
import { addLocal } from "@/pages/Wallet";
import { cn } from "@/lib/utils";
import { useI18n } from "@/lib/i18n";

type Verdict = { kind: "instant" | "wait" | "frozen" | "empty"; label: string; reason: string; delayH?: number };

/** Mirrors the contract's tiers for display; the contract itself is the judge. */
function verdict(amount: number, snap: Snapshot | undefined, capUsd: number): Verdict {
  if (!amount || amount <= 0) return { kind: "empty", label: "", reason: "" };
  if (snap?.status.frozen) return { kind: "frozen", label: "Frozen", reason: "Nothing can leave while the account is frozen." };
  const left = usd7(snap?.status.instant_left) ?? 0;
  if (amount <= left) return { kind: "instant", label: "Goes instantly", reason: `Within your ${usd(capUsd, 0)} daily instant limit (${usd(left)} left).` };
  const delayH = amount > 10_000 ? 72 : amount > 1_000 ? 48 : 24;
  return {
    kind: "wait",
    label: `Waits ${delayH}h`,
    reason: amount > capUsd ? `Over your ${usd(capUsd, 0)} instant limit. Your guardian is told and can stop it.` : `Only ${usd(left)} of today's instant limit is left.`,
    delayH,
  };
}

export interface SendPrefill {
  to: string;
  usd: string;
  /** From an assistant (MCP) request: always queue, never instant. */
  queue: boolean;
}

export function SendSheet({ open, onOpenChange, session, snap, onDone, prefill }: { open: boolean; onOpenChange: (o: boolean) => void; session: Session; snap?: Snapshot; onDone: () => void; prefill?: SendPrefill | null }) {
  const [to, setTo] = useState(prefill?.to ?? "");
  const [amount, setAmount] = useState(prefill?.usd ?? "");
  useEffect(() => {
    if (prefill) {
      setTo(prefill.to);
      setAmount(prefill.usd);
    }
  }, [prefill]);
  const [busy, setBusy] = useState(false);
  const { t } = useI18n();
  const [done, setDone] = useState<{ hash: string; kind: "sent" | "queued"; id?: string } | null>(null);
  const [people, setPeople] = useState<Record<string, string>>({});
  useEffect(() => {
    void env().then(({ cfg }) => setPeople(cfg.people ?? {}));
  }, []);
  useEffect(() => {
    if (!open) {
      setDone(null);
      setBusy(false);
    }
  }, [open]);

  const amt = Number(amount);
  const v0 = useMemo(() => verdict(amt, snap, session.instantCapUsd), [amt, snap, session.instantCapUsd]);
  const v: Verdict =
    prefill?.queue && v0.kind === "instant"
      ? { kind: "wait", label: "Waits 24h", reason: "Requested by an assistant, so it always waits and your guardian can stop it.", delayH: 24 }
      : v0;
  const validTo = /^[GC][A-Z2-7]{55}$|^M[A-Z2-7]{68}$/.test(to.trim());
  const fromAssistant = !!prefill?.queue;
  const [radar, setRadar] = useState<{ flagged: boolean; reporters: number; score: number; appeal?: string | null } | null>(null);
  useEffect(() => {
    setRadar(null);
    if (!validTo) return;
    let live = true;
    fetch(`${API}/radar/${to.trim()}`)
      .then((r) => r.json())
      .then((j) => live && setRadar(j))
      .catch(() => {});
    return () => {
      live = false;
    };
  }, [to, validTo]);

  const submit = async () => {
    if (!snap?.priceUsd) return;
    setBusy(true);
    try {
      const { cfg } = await env();
      const c = await client(session.account);
      const stroops = xlmFor(amt, snap.priceUsd);
      if (v.kind === "instant") {
        const r = await c.transfer(session.owner, cfg.assets.XLM, to.trim(), stroops);
        addLocal(session.account, { hash: r.hash, kind: "sent", to: to.trim(), usd: amt, at: new Date().toISOString() });
        setDone({ hash: r.hash, kind: "sent" });
      } else {
        const r = await c.queue(session.owner, cfg.assets.XLM, to.trim(), stroops);
        setDone({ hash: r.hash, kind: "queued", id: String(r.returnValue) });
      }
      onDone();
    } catch (e) {
      toast.error(friendlyError(e));
    } finally {
      setBusy(false);
    }
  };

  const chips = [
    ["Bob (shop)", people.bob],
    ["Landlord", people.landlord],
    ["Stranger", people.robber],
  ].filter((x) => x[1]) as [string, string][];

  return (
    <Drawer open={open} onOpenChange={onOpenChange}>
      <DrawerContent className="glass mx-auto max-w-md select-text border-white/10 bg-[oklch(0.19_0.035_245/0.92)]">
        <div className="mx-auto mt-3 h-1.5 w-12 rounded-full bg-white/20" />
        <AnimatePresence mode="wait">
          {done ? (
            <motion.div key="done" initial={{ opacity: 0, scale: 0.95 }} animate={{ opacity: 1, scale: 1 }} className="flex flex-col items-center px-6 pb-10 pt-8 text-center">
              <motion.div
                initial={{ scale: 0, rotate: -30 }}
                animate={{ scale: 1, rotate: 0 }}
                transition={{ type: "spring", stiffness: 220, damping: 14 }}
                className={cn("grid size-20 place-items-center rounded-full ring-1", done.kind === "sent" ? "bg-safe/15 text-safe ring-safe/40" : "bg-wait/15 text-wait ring-wait/40")}
              >
                {done.kind === "sent" ? <Check className="size-10" /> : <Clock className="size-10" />}
              </motion.div>
              <div className="mt-6 font-display text-3xl">{done.kind === "sent" ? t("send.sent") : `${t("home.waiting")} · #${done.id}`}</div>
              <p className="mt-2 max-w-xs text-sm text-muted-foreground">
                {done.kind === "sent"
                  ? `${usd(amt)} went to ${short(to)} instantly.`
                  : `${usd(amt)} to ${short(to)} will go in ${v.delayH ?? 24}h. Your guardian has been alerted and can stop it. You can cancel it any time.`}
              </p>
              <a href={explorer(done.hash)} target="_blank" rel="noreferrer" className="mt-4 flex items-center gap-1.5 text-sm text-safe">
                View on explorer <ExternalLink className="size-3.5" />
              </a>
              <Button className="mt-8 h-12 w-full rounded-2xl" onClick={() => onOpenChange(false)}>
                {t("send.done")}
              </Button>
            </motion.div>
          ) : (
            <motion.div key="form" initial={{ opacity: 0 }} animate={{ opacity: 1 }} className="px-6 pb-8">
              <DrawerHeader className="px-0 text-left">
                <DrawerTitle className="font-display text-3xl font-normal">{t("send.title")}</DrawerTitle>
                <DrawerDescription>{fromAssistant ? "An assistant asked to send this. Check every detail; it will wait and your guardian can stop it." : t("send.desc")}</DrawerDescription>
              </DrawerHeader>
              <label className="text-xs text-muted-foreground">{t("send.to")}</label>
              <Input value={to} onChange={(e) => setTo(e.target.value)} placeholder="G…, C… or M…" className="mt-1.5 h-12 rounded-xl font-mono text-xs" />
              {chips.length > 0 && (
                <div className="mt-2 flex flex-wrap gap-2">
                  {chips.map(([l, a]) => (
                    <button key={l} onClick={() => setTo(a)} className={cn("rounded-full px-3 py-1 text-xs ring-1", to === a ? "bg-safe/15 text-safe ring-safe/40" : "ring-white/15 hover:bg-white/5")}>
                      {l}
                    </button>
                  ))}
                  <span className="self-center text-[11px] text-muted-foreground">test addresses</span>
                </div>
              )}
              <AnimatePresence>
                {radar && radar.reporters > 0 && (
                  <motion.div initial={{ opacity: 0, height: 0 }} animate={{ opacity: 1, height: "auto" }} exit={{ opacity: 0, height: 0 }} className="overflow-hidden">
                    <div className={cn("mt-3 flex gap-3 rounded-2xl p-3 text-sm ring-1", radar.flagged ? "bg-danger/10 ring-danger/30" : "bg-wait/10 ring-wait/25")}>
                      <Radar className={cn("mt-0.5 size-4 shrink-0", radar.flagged ? "text-danger" : "text-wait")} />
                      <div>
                        <div className={cn("font-medium", radar.flagged ? "text-danger" : "text-wait")}>
                          {radar.flagged ? "Reported as a scam by other Lifeboats" : "Reported once, by a little-known account"}
                        </div>
                        <div className="text-xs text-muted-foreground">
                          {radar.reporters} guardian report{radar.reporters === 1 ? "" : "s"} after a veto. The scam radar is advice only; it never blocks a payment.
                          {radar.appeal && <span className="mt-1 block">Their reply: “{radar.appeal}”</span>}
                        </div>
                      </div>
                    </div>
                  </motion.div>
                )}
              </AnimatePresence>
              <label className="mt-5 block text-xs text-muted-foreground">{t("send.amount")}</label>
              <div className="relative mt-1.5">
                <span className="absolute left-4 top-1/2 -translate-y-1/2 font-display text-3xl text-muted-foreground">$</span>
                <Input inputMode="decimal" value={amount} onChange={(e) => setAmount(e.target.value.replace(/[^0-9.]/g, ""))} placeholder="0" className="h-16 rounded-xl pl-10 font-display text-4xl tabular" />
              </div>
              <div className="mt-2 flex gap-2">
                {[2, 5, 15, 25].map((n) => (
                  <button key={n} onClick={() => setAmount(String(n))} className="rounded-full px-3 py-1 text-xs ring-1 ring-white/15 hover:bg-white/5">
                    ${n}
                  </button>
                ))}
                <span className="ml-auto self-center text-xs text-muted-foreground">{amt > 0 && `≈ ${ngn(amt)}`}</span>
              </div>

              <AnimatePresence mode="wait">
                {v.kind !== "empty" && (
                  <motion.div
                    key={v.kind}
                    initial={{ opacity: 0, y: 6 }}
                    animate={{ opacity: 1, y: 0 }}
                    exit={{ opacity: 0, y: -6 }}
                    className={cn(
                      "mt-5 flex items-start gap-3 rounded-2xl p-4 ring-1",
                      v.kind === "instant" ? "bg-safe/10 ring-safe/30" : v.kind === "wait" ? "bg-wait/10 ring-wait/30" : "bg-danger/10 ring-danger/30",
                    )}
                  >
                    {v.kind === "instant" ? <Zap className="mt-0.5 size-5 text-safe" /> : v.kind === "wait" ? <Clock className="mt-0.5 size-5 text-wait" /> : <Snowflake className="mt-0.5 size-5 text-danger" />}
                    <div>
                      <div className={cn("font-medium", v.kind === "instant" ? "text-safe" : v.kind === "wait" ? "text-wait" : "text-danger")}>{v.kind === "instant" ? t("send.instant") : v.kind === "wait" ? t("send.waits", { h: v.delayH ?? 24 }) : t("home.frozen")}</div>
                      <div className="text-sm text-muted-foreground">{v.reason}</div>
                    </div>
                  </motion.div>
                )}
              </AnimatePresence>

              <Button className="mt-6 h-13 w-full rounded-2xl py-3.5 text-base" disabled={!validTo || !(amt > 0) || busy || v.kind === "frozen" || !snap?.priceUsd} onClick={submit}>
                {busy ? <Loader2 className="animate-spin" data-icon="inline-start" /> : <Fingerprint data-icon="inline-start" />}
                {v.kind === "wait" ? t("send.queue", { h: v.delayH ?? 24 }) : t("send.now")}
              </Button>
              <div className="mt-3 text-center text-[11px] text-muted-foreground">Signed with your {session.mode === "owner" ? "passkey" : "device key"} · fee sponsored</div>
            </motion.div>
          )}
        </AnimatePresence>
      </DrawerContent>
    </Drawer>
  );
}

export function ReceiveSheet({ open, onOpenChange, account }: { open: boolean; onOpenChange: (o: boolean) => void; account: string }) {
  const [mode, setMode] = useState<"plain" | "exchange">("plain");
  // A per-account deposit id: stable across visits so an exchange whitelist keeps working.
  const [depId, setDepId] = useState<bigint>(() => {
    const k = `lifeboat.depositId.${account}`;
    const saved = localStorage.getItem(k);
    if (saved) return BigInt(saved);
    const v = BigInt(1 + Math.floor(Math.random() * 999_999));
    localStorage.setItem(k, v.toString());
    return v;
  });
  const shown = useMemo(() => (mode === "plain" ? account : depositAddress(account, depId)), [mode, account, depId]);
  return (
    <Drawer open={open} onOpenChange={onOpenChange}>
      <DrawerContent className="glass mx-auto max-w-md select-text border-white/10 bg-[oklch(0.19_0.035_245/0.92)]">
        <div className="mx-auto mt-3 h-1.5 w-12 rounded-full bg-white/20" />
        <div className="flex flex-col items-center px-6 pb-10 pt-4 text-center">
          <DrawerHeader className="px-0">
            <DrawerTitle className="font-display text-3xl font-normal">Receive</DrawerTitle>
            <DrawerDescription>Share this address. Anyone on Stellar can send XLM or USDC to it.</DrawerDescription>
          </DrawerHeader>
          <div role="tablist" className="mb-3 grid w-full grid-cols-2 gap-1 rounded-2xl bg-white/5 p-1 text-sm">
            {(
              [
                ["plain", "Stellar address"],
                ["exchange", "Exchange deposit"],
              ] as const
            ).map(([k, l]) => (
              <button key={k} role="tab" aria-selected={mode === k} onClick={() => setMode(k)} className={cn("h-10 rounded-xl transition", mode === k ? "bg-white/15 text-foreground" : "text-muted-foreground")}>
                {l}
              </button>
            ))}
          </div>
          <motion.div key={shown} initial={{ scale: 0.9, opacity: 0 }} animate={{ scale: 1, opacity: 1 }} className="mt-2 rounded-3xl bg-white p-4">
            <QRCodeSVG value={shown} size={200} title="Receive address QR code" role="img" />
          </motion.div>
          <div data-testid="receive-address" className="mt-5 break-all rounded-xl bg-white/5 p-3 font-mono text-xs">{shown}</div>
          <Button
            variant="outline"
            className="mt-4 h-11 w-full rounded-2xl"
            onClick={() => {
              void navigator.clipboard.writeText(shown);
              toast.success("Address copied");
            }}
          >
            <Copy data-icon="inline-start" /> Copy address
          </Button>
          {mode === "plain" ? (
            <p className="mt-4 text-xs text-muted-foreground">This is a contract address (C…). If an exchange won't accept it, use “Exchange deposit”, “Any chain” or “Top up”.</p>
          ) : (
            <div className="mt-4 space-y-2 text-left text-xs text-muted-foreground">
              <p>
                A muxed contract address (W…): your Lifeboat with deposit tag <span className="font-mono text-foreground">#{depId.toString()}</span> built in. Money lands in this same Lifeboat; the tag shows up in your history so you can tell
                exchange deposits apart.
              </p>
              <p>Exchange support for W… addresses varies. If yours rejects it, send to the plain address, or use “Any chain” (USDC via CCTP) or “Top up” (anchor).</p>
              <button
                className="underline underline-offset-2"
                onClick={() => {
                  const v = BigInt(1 + Math.floor(Math.random() * 999_999));
                  localStorage.setItem(`lifeboat.depositId.${account}`, v.toString());
                  setDepId(v);
                }}
              >
                New deposit tag
              </button>
            </div>
          )}
        </div>
      </DrawerContent>
    </Drawer>
  );
}
