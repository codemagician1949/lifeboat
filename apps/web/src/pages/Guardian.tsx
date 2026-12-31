import { useCallback, useEffect, useState } from "react";
import { AnimatePresence, motion } from "framer-motion";
import { AlertTriangle, Ban, Check, EyeOff, Languages, Loader2, Radar, ShieldAlert, ShieldCheck, Snowflake, Sparkles, Vault } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { api, client, env, usePoll, type HistoryEvent, type Session, type Snapshot } from "@/lib/lifeboat";
import { countdown, explorer, short, usd, usd7 } from "@/lib/format";
import { friendlyError } from "@/lib/errors";
import { cn } from "@/lib/utils";
import { RadarClient, radarErrorName, type PendingTransfer } from "@lifeboat/sdk";
import { Switch } from "@/components/ui/switch";
import { HelpRecover, describeChange } from "@/components/proposals";

type Lang = "en" | "pcm" | "yo" | "ha" | "ig";
const LANGS: { k: Lang; l: string }[] = [
  { k: "en", l: "English" },
  { k: "pcm", l: "Pidgin" },
  { k: "yo", l: "Yorùbá" },
  { k: "ha", l: "Hausa" },
  { k: "ig", l: "Igbo" },
];

const RADAR_FRIENDLY: Record<string, string> = {
  NotEligible: "Anonymous reporting opens once this Lifeboat is 7 days old and holds at least $50. That keeps throwaway accounts out.",
  AlreadyJoined: "This Lifeboat already has an anonymous reporter.",
  NullifierUsed: "You have already reported this address anonymously.",
  UnknownGuardian: "That key isn't a guardian of this account.",
  InvalidProof: "The proof didn't check out. Try again.",
  UnknownRoot: "The group changed while you were proving. Try again.",
  AlreadyReported: "This veto was already reported.",
  RateLimited: "That's 3 reports today from this Lifeboat. Try again tomorrow.",
};
const radarError = (e: unknown) => {
  const n = radarErrorName(e);
  return n && RADAR_FRIENDLY[n] ? RADAR_FRIENDLY[n] : friendlyError(e);
};

/** Anonymous scam reports: is this guardian in the radar's group, and how big is it? */
function useAnonRadar(session: Session) {
  const [state, setState] = useState<{ member: boolean; size: number } | null>(null);
  const load = useCallback(async () => {
    const { cfg, chain, relay } = await env();
    if (!cfg.radar) return;
    const r = new RadarClient(chain, cfg.radar, relay);
    const [g, member] = await Promise.all([r.group(), r.isMember(session.guardian, session.account)]);
    setState({ member, size: g.size });
  }, [session.account, session.guardian]);
  useEffect(() => {
    load().catch(() => setState(null));
  }, [load]);
  return { state, reload: load };
}

function AnonRadarCard({ session, anon }: { session: Session; anon: ReturnType<typeof useAnonRadar> }) {
  const [busy, setBusy] = useState(false);
  const join = async () => {
    setBusy(true);
    try {
      const { cfg, chain, relay } = await env();
      const r = await new RadarClient(chain, cfg.radar!, relay).join(session.guardian, session.account);
      toast.success("You can now report scams anonymously.", { action: { label: "Explorer", onClick: () => window.open(explorer(r.hash)) } });
      await anon.reload();
    } catch (e) {
      toast.error(radarError(e));
    } finally {
      setBusy(false);
    }
  };
  if (!anon.state) return null;
  return (
    <div className="glass flex items-start gap-3 rounded-2xl p-4">
      <EyeOff className="mt-0.5 size-5 shrink-0 text-safe" />
      <div className="min-w-0 flex-1 text-sm">
        <div className="font-medium">Anonymous scam reports</div>
        <p className="mt-1 text-xs leading-relaxed text-muted-foreground">
          {anon.state.member
            ? `You're one of ${anon.state.size} guardian${anon.state.size === 1 ? "" : "s"} who can report anonymously. A report proves "one of us" with zero knowledge; nobody learns which family was targeted.`
            : "Report a scammer without saying which family they targeted. Join once: the join is public, your reports are not."}
        </p>
        {!anon.state.member && (
          <Button size="sm" variant="outline" className="mt-3" onClick={join} disabled={busy}>
            {busy && <Loader2 className="animate-spin" />} Join (once)
          </Button>
        )}
      </div>
    </div>
  );
}

interface Copilot {
  score: number;
  level: "low" | "medium" | "high";
  reasons: { code: string; text: string; weight: number }[];
  recommendation: "let-it-wait" | "call-first" | "veto";
  headline: string;
  explanation: string;
  source: "rules" | "claude";
}

function Gauge({ score }: { score: number }) {
  const color = score >= 60 ? "var(--danger)" : score >= 30 ? "var(--wait)" : "var(--safe)";
  const r = 34, c = Math.PI * r;
  return (
    <div className="relative h-[52px] w-[88px]">
      <svg viewBox="0 0 88 52" className="absolute inset-0">
        <path d="M10 46 A34 34 0 0 1 78 46" fill="none" stroke="oklch(1 0 0 / 0.1)" strokeWidth="8" strokeLinecap="round" />
        <motion.path
          d="M10 46 A34 34 0 0 1 78 46"
          fill="none"
          stroke={color}
          strokeWidth="8"
          strokeLinecap="round"
          strokeDasharray={c}
          initial={{ strokeDashoffset: c }}
          animate={{ strokeDashoffset: c * (1 - score / 100) }}
          transition={{ duration: 1.1, ease: [0.22, 1, 0.36, 1] }}
        />
      </svg>
      <div className="absolute inset-x-0 bottom-0 text-center font-display text-2xl tabular" style={{ color }}>
        {score}
      </div>
    </div>
  );
}

function TransferCard({ session, t, refresh, anonMember }: { session: Session; t: PendingTransfer; refresh: () => void; anonMember: boolean }) {
  const [lang, setLang] = useState<Lang>(() => (localStorage.getItem("lifeboat.lang") as Lang) || "en");
  const [cp, setCp] = useState<Copilot | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [confirm, setConfirm] = useState(false);
  const [scam, setScam] = useState(false);
  const [anonymous, setAnonymous] = useState(false);
  const [now, setNow] = useState(Date.now() / 1000);
  useEffect(() => {
    const i = setInterval(() => setNow(Date.now() / 1000), 1000);
    return () => clearInterval(i);
  }, []);
  useEffect(() => {
    setCp(null);
    api<Copilot>("/copilot/explain", { account: session.account, transferId: String(t.id), lang }).then(setCp).catch(() => {});
  }, [session.account, t.id, lang]);

  const act = async (what: "veto" | "approve") => {
    setBusy(what);
    try {
      const c = await client(session.account);
      const r = what === "veto" ? await c.veto(session.guardian, t.id) : await c.approve([session.guardian], t.id);
      toast.success(what === "veto" ? `Vetoed #${t.id}. The money stays put.` : `Released #${t.id} early, unchanged.`, {
        action: { label: "Explorer", onClick: () => window.open(explorer(r.hash)) },
      });
      if (what === "veto" && scam) {
        const { cfg, chain, relay } = await env();
        if (cfg.radar) {
          const radar = new RadarClient(chain, cfg.radar, relay);
          const done = () => toast.success("Reported to the scam radar. Every Lifeboat's Copilot will now warn about this address.");
          if (anonymous && anonMember) {
            setBusy("proof");
            // The proof is made on this phone; the relayer submits it, so no account of yours signs the transaction.
            await radar
              .proveReport(session.guardian, session.account, t.to)
              .then((p) => radar.reportAnon(t.to, p))
              .then(done)
              .catch((e) => toast.error(`Anonymous report failed: ${radarError(e)}`));
          } else {
            await radar
              .report(session.guardian, session.account, t.id)
              .then(done)
              .catch((e) => toast.error(`Scam report failed: ${radarError(e)}`));
          }
        }
      }
      refresh();
    } catch (e) {
      toast.error(friendlyError(e));
    } finally {
      setBusy(null);
      setConfirm(false);
    }
  };

  const tone = cp ? (cp.score >= 60 ? "danger" : cp.score >= 30 ? "wait" : "safe") : "wait";
  return (
    <motion.div layout initial={{ opacity: 0, y: 12 }} animate={{ opacity: 1, y: 0 }} className={cn("glass overflow-hidden rounded-3xl ring-1", tone === "danger" ? "ring-danger/30" : tone === "wait" ? "ring-wait/25" : "ring-safe/20")}>
      <div className="p-5">
        <div className="flex items-start justify-between gap-3">
          <div>
            <div className="text-xs text-muted-foreground">Transfer #{String(t.id)} · leaves in {countdown(Number(t.executable_after), now)}</div>
            <div className="mt-1 font-display text-3xl tabular">{usd(usd7(t.usd))}</div>
            <div className="text-sm text-muted-foreground">to <span className="font-mono">{short(t.to, 6)}</span></div>
          </div>
          {cp ? <Gauge score={cp.score} /> : <Loader2 className="mt-2 size-5 animate-spin text-muted-foreground" />}
        </div>

        <AnimatePresence mode="wait">
          {cp && (
            <motion.div key={lang + cp.headline} initial={{ opacity: 0 }} animate={{ opacity: 1 }} exit={{ opacity: 0 }} className="mt-4 rounded-2xl bg-black/20 p-4">
              <div className="flex items-center gap-2 text-xs text-safe">
                <Sparkles className="size-3.5" /> Guardian Copilot {cp.source === "claude" ? "· Claude" : "· rules"}
              </div>
              <div className="mt-2 font-medium leading-snug">{cp.headline}</div>
              <ul className="mt-2 space-y-1 text-sm text-muted-foreground">
                {cp.reasons.filter((r) => r.weight > 0).slice(0, 4).map((r) => (
                  <li key={r.code} className="flex gap-2"><span className="text-white/30">•</span>{r.text}</li>
                ))}
              </ul>
            </motion.div>
          )}
        </AnimatePresence>
        <div className="mt-3 flex items-center gap-1.5 overflow-x-auto">
          <Languages className="size-3.5 shrink-0 text-muted-foreground" />
          {LANGS.map((x) => (
            <button key={x.k} onClick={() => setLang(x.k)} className={cn("shrink-0 rounded-full px-2.5 py-0.5 text-[11px] ring-1", lang === x.k ? "bg-safe/15 text-safe ring-safe/40" : "ring-white/10 text-muted-foreground")}>
              {x.l}
            </button>
          ))}
        </div>
        <label className="mt-3 flex items-center justify-between gap-3 rounded-2xl bg-white/[0.03] px-3 py-2.5 text-xs ring-1 ring-white/5">
          <span className="flex items-center gap-2">
            <Radar className="size-4 text-danger" />
            <span>
              <span className="block text-sm">Veto and report as a scam</span>
              <span className="text-muted-foreground">Warns every Lifeboat. Advice only; it never blocks anyone.</span>
            </span>
          </span>
          <Switch aria-label="Veto and report as a scam" checked={scam} onCheckedChange={(v: boolean) => setScam(v)} />
        </label>
        {scam && anonMember && (
          <label className="mt-2 flex items-center justify-between gap-3 rounded-2xl bg-white/[0.03] px-3 py-2.5 text-xs ring-1 ring-white/5">
            <span className="flex items-center gap-2">
              <EyeOff className="size-4 text-safe" />
              <span>
                <span className="block text-sm">Report anonymously</span>
                <span className="text-muted-foreground">A zero-knowledge proof made on this phone. Counts a quarter of a full report.</span>
              </span>
            </span>
            <Switch aria-label="Report anonymously" checked={anonymous} onCheckedChange={(v: boolean) => setAnonymous(v)} />
          </label>
        )}
      </div>
      <div className="grid grid-cols-2 gap-px bg-white/5">
        <button onClick={() => act("veto")} disabled={!!busy} className="flex items-center justify-center gap-2 bg-danger/15 py-4 font-medium text-danger hover:bg-danger/25 disabled:opacity-50">
          {busy === "veto" || busy === "proof" ? <Loader2 className="size-4 animate-spin" /> : <Ban className="size-4" />} {busy === "proof" ? "Proving…" : "Veto"}
        </button>
        <button onClick={() => setConfirm(true)} disabled={!!busy} className="flex items-center justify-center gap-2 bg-white/[0.03] py-4 text-sm hover:bg-white/[0.06] disabled:opacity-50">
          {busy === "approve" ? <Loader2 className="size-4 animate-spin" /> : <Check className="size-4" />} Release early
        </button>
      </div>
      <Dialog open={confirm} onOpenChange={setConfirm}>
        <DialogContent className="glass max-w-sm border-white/10 bg-[oklch(0.19_0.035_245/0.95)]">
          <DialogHeader>
            <DialogTitle className="flex items-center gap-2 font-display text-2xl font-normal">
              <AlertTriangle className="size-5 text-wait" /> Is someone rushing you?
            </DialogTitle>
            <DialogDescription className="leading-relaxed">
              Urgent requests to approve are the most common scam. Call the owner on a number you already know before releasing {usd(usd7(t.usd))} to {short(t.to)}.
              Early release can't change the recipient or the amount.
            </DialogDescription>
          </DialogHeader>
          <DialogFooter className="gap-2">
            <Button variant="outline" onClick={() => setConfirm(false)}>Let it wait</Button>
            <Button onClick={() => act("approve")} disabled={!!busy}>
              {busy === "approve" && <Loader2 className="animate-spin" />} I called. Release it.
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </motion.div>
  );
}

export default function Guardian({ session, snap, refresh, standalone = false }: { session: Session; snap?: Snapshot; hist: HistoryEvent[]; refresh: () => void; standalone?: boolean }) {
  const [busy, setBusy] = useState<string | null>(null);
  const anon = useAnonRadar(session);
  const proposals = usePoll(async () => (await client(session.account)).adminPending() as Promise<any[]>, [session.account], 9000);

  const emergency = async (what: "freeze" | "rescue") => {
    setBusy(what);
    try {
      const { cfg } = await env();
      const c = await client(session.account);
      const r = what === "freeze" ? await c.freezeAsGuardian(session.guardian) : await c.rescue(session.guardian, Object.values(cfg.assets));
      toast.success(what === "freeze" ? "Frozen. Only a rescue can move money now." : `Rescued ${Object.keys(cfg.assets).join(" and ")} to the owner's vault (any other token stays: rescue it from the CLI by listing it).`, {
        action: { label: "Explorer", onClick: () => window.open(explorer(r.hash)) },
      });
      refresh();
    } catch (e) {
      toast.error(friendlyError(e));
    } finally {
      setBusy(null);
    }
  };

  const vetoProposal = async (id: bigint) => {
    setBusy(`p${id}`);
    try {
      const c = await client(session.account);
      await c.vetoProposal(session.guardian, id);
      toast.success(`Rule change #${id} vetoed.`);
      void proposals.refresh();
      refresh();
    } catch (e) {
      toast.error(friendlyError(e));
    } finally {
      setBusy(null);
    }
  };

  const pending = snap?.pending ?? [];
  const props = (proposals.data ?? []).filter((p) => p.status?.[0] === "Pending");
  return (
    <div className="space-y-5 pb-6">
      <div>
        <h2 className="font-display text-3xl">Guardian</h2>
        <p className="mt-1 text-sm text-muted-foreground">
          {standalone
            ? "Your ML-DSA-65 key is unlocked on this phone. Every action below is signed here; you can stop or rescue, never redirect."
            : "In practice mode this device also holds the guardian's ML-DSA-65 key. In real life it's on your guardian's phone (Rules → Guardians → Invite), or an air-gapped laptop with the CLI."}
        </p>
      </div>

      <div className="grid grid-cols-2 gap-3">
        <motion.button whileTap={{ scale: 0.96 }} onClick={() => emergency("freeze")} disabled={!!busy || snap?.status.frozen} className="glass flex items-center gap-3 rounded-2xl p-4 text-left disabled:opacity-50">
          {busy === "freeze" ? <Loader2 className="size-5 animate-spin text-danger" /> : <Snowflake className="size-5 text-danger" />}
          <div>
            <div className="text-sm font-medium">Freeze</div>
            <div className="text-[11px] text-muted-foreground">Stops every outflow</div>
          </div>
        </motion.button>
        <motion.button whileTap={{ scale: 0.96 }} onClick={() => emergency("rescue")} disabled={!!busy || !snap} className="glass flex items-center gap-3 rounded-2xl p-4 text-left disabled:opacity-50">
          {busy === "rescue" ? <Loader2 className="size-5 animate-spin text-safe" /> : <Vault className="size-5 text-safe" />}
          <div>
            <div className="text-sm font-medium">Rescue</div>
            <div className="text-[11px] text-muted-foreground">XLM and USDC, only to the owner's vault</div>
          </div>
        </motion.button>
      </div>

      {pending.length === 0 && props.length === 0 && (
        <div className="glass flex flex-col items-center rounded-3xl px-6 py-10 text-center">
          <ShieldCheck className="size-10 text-safe" />
          <div className="mt-3 font-medium">All quiet</div>
          <div className="mt-1 text-sm text-muted-foreground">When a big transfer or a rule change is queued, it shows up here with the Copilot's explanation.</div>
        </div>
      )}

      <div className="space-y-4">
        {pending.map((t) => <TransferCard key={String(t.id)} session={session} t={t} refresh={refresh} anonMember={!!anon.state?.member} />)}
      </div>

      {props.length > 0 && (
        <section className="space-y-3">
          <h3 className="px-1 text-sm font-medium">Rule changes waiting</h3>
          {props.map((p) => (
            <div key={String(p.id)} className="glass flex items-center justify-between rounded-2xl p-4">
              <div className="flex items-center gap-3">
                <ShieldAlert className="size-5 text-wait" />
                <div>
                  <div className="text-sm font-medium">#{String(p.id)} · {describeChange(p.change).title}</div>
                  <div className="text-xs text-muted-foreground">
                    {describeChange(p.change).detail} · {p.change[0] === "Recovery" ? `applies in ${countdown(Number(p.apply_after))}; only the owner can cancel it` : `applies in ${countdown(Number(p.apply_after))} unless vetoed`}
                  </div>
                </div>
              </div>
              {p.change[0] !== "Recovery" && (
                <Button variant="destructive" size="sm" onClick={() => vetoProposal(BigInt(p.id))} disabled={busy === `p${p.id}`}>
                  {busy === `p${p.id}` ? <Loader2 className="animate-spin" /> : <Ban />} Veto
                </Button>
              )}
            </div>
          ))}
        </section>
      )}

      <AnonRadarCard session={session} anon={anon} />

      <HelpRecover session={session} />
    </div>
  );
}
