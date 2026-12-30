import { useEffect, useMemo, useState } from "react";
import { AnimatePresence, motion } from "framer-motion";
import {
  Activity,
  ArrowDownLeft,
  ArrowUpRight,
  Ban,
  Check,
  Clock,
  ExternalLink,
  Home,
  Loader2,
  Lock,
  QrCode,
  Settings as SettingsIcon,
  ShieldAlert,
  ShieldCheck,
  Siren,
  Snowflake,
  Sparkles,
  Undo2,
  Vault,
  X,
} from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Logo } from "@/components/brand";
import { SendSheet, ReceiveSheet, type SendPrefill } from "@/components/send";
import { AnyChainSheet, CashOutSheet, MONEY_ACTIONS, TopUpSheet } from "@/components/money";
import { MoveInSheet } from "@/components/movein";
import Guardian from "./Guardian";
import Settings from "./Settings";
import { client, freezeKey, snapshot, usePoll, useGuardianStatus, API, type HistoryEvent, type Session, type Snapshot, type Wallet } from "@/lib/lifeboat";
import { countdown, explorer, ngn, ngnRateLabel, short, usd, usd7, useFx, xlm } from "@/lib/format";
import { cn } from "@/lib/utils";
import { friendlyError } from "@/lib/errors";
import { useI18n } from "@/lib/i18n";
import { ParentHome } from "@/components/parent";
import { startDrill, useDrill } from "@/components/drill";
import { GraduationCap, Smartphone, Swords } from "lucide-react";

type Tab = "home" | "activity" | "guardian" | "settings";

export interface LocalTx {
  hash: string;
  kind: "sent" | "queued";
  to: string;
  usd: number;
  at: string;
}
const localKey = (a: string) => `lifeboat.local.${a}`;
export const localLog = (a: string): LocalTx[] => JSON.parse(localStorage.getItem(localKey(a)) ?? "[]");
export const addLocal = (a: string, t: LocalTx) => localStorage.setItem(localKey(a), JSON.stringify([t, ...localLog(a)].slice(0, 50)));

export function useHistory(account: string) {
  return usePoll<HistoryEvent[]>(async () => (await fetch(`${API}/history/${account}`)).json(), [account], 7000);
}

export default function WalletApp({ wallet, session, onLock, onReset, onWallet }: { wallet: Wallet; session: Session; onLock: () => void; onReset: () => void; onWallet: (w: Wallet) => void }) {
  const [tab, setTab] = useState<Tab>("home");
  const { parent } = useI18n();
  const [send, setSend] = useState(false);
  const [receive, setReceive] = useState(false);
  const [money, setMoney] = useState<(typeof MONEY_ACTIONS)[number]["k"] | null>(null);
  // Approval links (e.g. from the MCP server): /app?send_to=…&send_usd=…&queue=1, /app?contact=…
  const [prefill, setPrefill] = useState<SendPrefill | null>(null);
  const [prefillContact, setPrefillContact] = useState<string | null>(null);
  useEffect(() => {
    const q = new URLSearchParams(window.location.search);
    const to = q.get("send_to");
    const c = q.get("contact");
    if (to && session.mode === "owner") {
      setPrefill({ to, usd: q.get("send_usd") ?? "", queue: q.get("queue") === "1" });
      setSend(true);
    } else if (c && session.mode === "owner") {
      setPrefillContact(c);
      setTab("settings");
    }
    if (to || c) window.history.replaceState(null, "", window.location.pathname);
  }, [session.mode]);
  const snap = usePoll(() => snapshot(session.account), [session.account], 6000);
  const hist = useHistory(session.account);
  const refresh = () => {
    void snap.refresh();
    void hist.refresh();
  };

  return (
    <div className="ocean-bg grain min-h-screen">
      <div className="mx-auto flex min-h-screen max-w-md flex-col pb-28">
        <header className="flex items-center justify-between px-5 pb-2 pt-5">
          <div className="flex items-center gap-2">
            <Logo className="size-7" />
            <div>
              <div className="text-sm font-medium leading-tight">Lifeboat</div>
              <div className="text-[11px] text-muted-foreground">Testnet · {short(session.account, 4)}</div>
            </div>
          </div>
          <Button variant="ghost" size="icon" onClick={onLock} aria-label="Lock">
            <Lock />
          </Button>
        </header>
        <AnimatePresence mode="wait">
          <motion.main
            key={tab}
            initial={{ opacity: 0, y: 10 }}
            animate={{ opacity: 1, y: 0 }}
            exit={{ opacity: 0, y: -10 }}
            transition={{ duration: 0.22 }}
            className="flex-1 px-5"
          >
            <OfflineNotice stale={!!snap.error && !!snap.data} />
            {tab === "home" && parent && <ParentHome session={session} wallet={wallet} snap={snap.data} onSend={() => setSend(true)} onReceive={() => setReceive(true)} refresh={refresh} />}
            {tab === "home" && !parent && <HomeTab session={session} snap={snap.data} error={snap.error} hist={hist.data ?? []} onSend={() => setSend(true)} onReceive={() => setReceive(true)} onMoney={setMoney} refresh={refresh} wallet={wallet} />}
            {tab === "activity" && <ActivityTab account={session.account} hist={hist.data ?? []} />}
            {tab === "guardian" && !wallet.recovered && <Guardian session={session} snap={snap.data} hist={hist.data ?? []} refresh={refresh} />}
            {tab === "guardian" && wallet.recovered && (
              <div className="glass rounded-3xl p-6 text-sm text-muted-foreground">
                <div className="font-display text-2xl text-foreground">Your guardians</div>
                <p className="mt-2">This phone took over your Lifeboat through recovery. It is the owner only. Your guardians keep their own keys on their own phones, and they still see every big transfer and rule change.</p>
              </div>
            )}
            {tab === "settings" && <Settings session={session} wallet={wallet} snap={snap.data} refresh={refresh} onReset={onReset} onWallet={onWallet} prefillContact={prefillContact} />}
          </motion.main>
        </AnimatePresence>
      </div>
      {!(parent && tab === "home") && <BottomNav tab={tab} setTab={setTab} onSend={() => setSend(true)} badge={snap.data?.pending.length ?? 0} />}
      <SendSheet open={send} onOpenChange={(o) => { setSend(o); if (!o) setPrefill(null); }} session={session} snap={snap.data} onDone={refresh} prefill={prefill} />
      <ReceiveSheet open={receive} onOpenChange={setReceive} account={session.account} />
      <CashOutSheet open={money === "cashout"} onOpenChange={(o) => !o && setMoney(null)} session={session} snap={snap.data} onDone={refresh} />
      <TopUpSheet open={money === "topup"} onOpenChange={(o) => !o && setMoney(null)} session={session} onDone={refresh} />
      <AnyChainSheet open={money === "anychain"} onOpenChange={(o) => !o && setMoney(null)} session={session} onDone={refresh} />
      <MoveInSheet open={money === "movein"} onOpenChange={(o) => !o && setMoney(null)} session={session} onDone={refresh} />
    </div>
  );
}

function BottomNav({ tab, setTab, onSend, badge }: { tab: Tab; setTab: (t: Tab) => void; onSend: () => void; badge: number }) {
  const { t } = useI18n();
  const items: { k: Tab; icon: typeof Home; l: string }[] = [
    { k: "home", icon: Home, l: t("nav.home") },
    { k: "activity", icon: Activity, l: t("nav.activity") },
    { k: "guardian", icon: ShieldCheck, l: t("nav.guardian") },
    { k: "settings", icon: SettingsIcon, l: t("nav.rules") },
  ];
  return (
    <nav className="fixed inset-x-0 bottom-0 z-40 pb-[env(safe-area-inset-bottom)]">
      <div className="glass mx-auto mb-3 flex max-w-md items-center justify-around rounded-3xl px-2 py-2">
        {items.slice(0, 2).map((x) => <NavBtn key={x.k} {...x} active={tab === x.k} onClick={() => setTab(x.k)} />)}
        <motion.button whileTap={{ scale: 0.92 }} onClick={onSend} className="-mt-8 grid size-16 place-items-center rounded-2xl bg-primary text-primary-foreground shadow-[0_12px_40px_-8px_oklch(0.84_0.13_188/0.8)]" aria-label="Send">
          <ArrowUpRight className="size-7" />
        </motion.button>
        {items.slice(2).map((x) => <NavBtn key={x.k} {...x} active={tab === x.k} onClick={() => setTab(x.k)} badge={x.k === "guardian" ? badge : 0} />)}
      </div>
    </nav>
  );
}

function NavBtn({ icon: Icon, l, active, onClick, badge = 0 }: { icon: typeof Home; l: string; active: boolean; onClick: () => void; badge?: number }) {
  return (
    <button onClick={onClick} className={cn("relative flex w-16 flex-col items-center gap-1 rounded-xl py-1.5 text-[11px] transition-colors", active ? "text-safe" : "text-muted-foreground")}>
      <Icon className="size-5" />
      {l}
      {badge > 0 && <span className="absolute right-3 top-0.5 grid size-4 place-items-center rounded-full bg-wait text-[10px] font-semibold text-primary-foreground">{badge}</span>}
      {active && <motion.span layoutId="nav-dot" className="absolute -bottom-0.5 h-1 w-6 rounded-full bg-safe" />}
    </button>
  );
}

function Ring({ value, max, size = 76 }: { value: number; max: number; size?: number }) {
  const r = (size - 10) / 2;
  const c = 2 * Math.PI * r;
  const pct = max > 0 ? Math.max(0, Math.min(1, value / max)) : 0;
  return (
    <svg width={size} height={size} className="-rotate-90">
      <circle cx={size / 2} cy={size / 2} r={r} stroke="oklch(1 0 0 / 0.1)" strokeWidth="8" fill="none" />
      <motion.circle
        cx={size / 2}
        cy={size / 2}
        r={r}
        stroke="var(--safe)"
        strokeWidth="8"
        strokeLinecap="round"
        fill="none"
        strokeDasharray={c}
        initial={{ strokeDashoffset: c }}
        animate={{ strokeDashoffset: c * (1 - pct) }}
        transition={{ duration: 1, ease: [0.22, 1, 0.36, 1] }}
      />
    </svg>
  );
}

function HomeTab({ session, wallet, snap, error, hist, onSend, onReceive, onMoney, refresh }: { session: Session; wallet: Wallet; snap?: Snapshot; error?: string; hist: HistoryEvent[]; onSend: () => void; onReceive: () => void; onMoney: (k: (typeof MONEY_ACTIONS)[number]["k"]) => void; refresh: () => void }) {
  const fxNow = useFx();
  const [robbed, setRobbed] = useState(false);
  const { t } = useI18n();
  const guardians = useGuardianStatus(session, wallet);
  const frozen = snap?.status.frozen;
  const left = usd7(snap?.status.instant_left) ?? 0;

  const imRobbed = async () => {
    setRobbed(true);
    try {
      const c = await client(session.account);
      // The freeze-only key needs no passkey prompt. If it isn't active on-chain
      // yet (a recovered phone re-arming it), fall back to the owner's passkey.
      const r =
        session.mode === "owner" && wallet.freezeSeed
          ? await c.freezeWithKey(freezeKey(wallet)).catch(() => c.freezeAsOwner(session.owner))
          : await c.freezeAsOwner(session.owner);
      toast.success(t("home.robbedDone"), { action: { label: "View", onClick: () => window.open(explorer(r.hash)) } });
      refresh();
    } catch (e) {
      toast.error(friendlyError(e));
    } finally {
      setRobbed(false);
    }
  };

  return (
    <div className="space-y-5 pb-6">
      <AnimatePresence>
        {frozen && (
          <motion.div initial={{ opacity: 0, height: 0 }} animate={{ opacity: 1, height: "auto" }} exit={{ opacity: 0, height: 0 }} className="overflow-hidden">
            <div className="flex items-start gap-3 rounded-2xl bg-danger/10 p-4 text-sm ring-1 ring-danger/30">
              <Snowflake className="mt-0.5 size-5 shrink-0 text-danger" />
              <div>
                <div className="font-medium text-danger">{t("home.frozen")}</div>
                <div className="text-muted-foreground">{t("home.frozenDesc")}</div>
              </div>
            </div>
          </motion.div>
        )}
      </AnimatePresence>

      <motion.section layout className="glass relative overflow-hidden rounded-[28px] p-6">
        <div className="pointer-events-none absolute -right-12 -top-12 size-44 rounded-full bg-[oklch(0.84_0.13_188/0.12)] blur-2xl" />
        <div className="flex items-center gap-2 text-xs text-safe">
          <ShieldCheck className="size-4" /> {t("home.protected")}
        </div>
        {(guardians === "practice" || guardians === "none") && (
          <div className="mt-2 text-[11px] leading-snug text-wait" data-testid="guardian-status">
            {t(guardians === "practice" ? "home.practiceGuardian" : "home.noGuardian")}
          </div>
        )}
        <div className="mt-5 text-[11px] uppercase tracking-[0.2em] text-muted-foreground">{t("home.balance")}</div>
        {snap ? (
          <>
            <motion.div key={String(snap.balance)} initial={{ opacity: 0.4 }} animate={{ opacity: 1 }} className="font-display text-5xl tabular">
              {usd(snap.balanceUsd)}
            </motion.div>
            <div className="mt-1 text-sm text-muted-foreground tabular">
              {xlm(snap.balance)} XLM · ≈ {ngn(snap.balanceUsd)}
            </div>
            <div className="mt-0.5 text-[11px] text-muted-foreground/70 tabular" title={fxNow.detail} data-testid="fx-rate">
              {ngnRateLabel(fxNow)}
            </div>
          </>
        ) : error ? (
          <div className="mt-2 text-sm text-danger">{error}</div>
        ) : (
          <div className="mt-2 h-12 w-48 animate-pulse rounded-xl bg-white/10" />
        )}
        <div className="mt-6 flex items-center gap-4">
          <div className="relative">
            <Ring value={left} max={session.instantCapUsd} />
            <div className="absolute inset-0 grid place-items-center">
              <Sparkles className="size-5 text-safe" />
            </div>
          </div>
          <div className="text-sm">
            <div className="font-medium tabular">{t("home.instantLeft", { x: usd(left) })}</div>
            <div className="text-muted-foreground">{t("home.overWaits", { cap: usd(session.instantCapUsd, 0) })}</div>
          </div>
        </div>
      </motion.section>

      <div className="grid grid-cols-3 gap-3">
        {[
          { k: "send", icon: ArrowUpRight, l: t("home.send"), onClick: onSend, cls: "text-safe" },
          { k: "receive", icon: QrCode, l: t("home.receive"), onClick: onReceive, cls: "text-safe" },
          { k: "robbed", icon: robbed ? Loader2 : Siren, l: t("home.robbed"), onClick: imRobbed, cls: cn("text-danger", robbed && "animate-spin") },
        ].map((a) => (
          <motion.button key={a.k} whileTap={{ scale: 0.95 }} onClick={a.onClick} disabled={a.k === "robbed" && (robbed || frozen)} className="glass flex flex-col items-center gap-2 rounded-2xl px-2 py-4 text-xs disabled:opacity-50">
            <a.icon className={cn("size-6", a.cls)} />
            {a.l}
          </motion.button>
        ))}
      </div>

      <div className="grid grid-cols-2 gap-2 min-[400px]:grid-cols-4">
        {MONEY_ACTIONS.map((a) => (
          <motion.button key={a.k} whileTap={{ scale: 0.95 }} onClick={() => onMoney(a.k)} className="flex min-h-11 items-center justify-center gap-1 whitespace-nowrap rounded-full bg-white/[0.04] px-2 py-2.5 text-xs ring-1 ring-white/10 hover:bg-white/[0.07]">
            <a.icon className="size-4 text-safe" /> {a.l}
          </motion.button>
        ))}
      </div>

      <Pending session={session} snap={snap} refresh={refresh} />

      {session.mode === "owner" && <DrillCard wallet={wallet} />}

      <section>
        <div className="mb-2 flex items-center justify-between px-1">
          <h3 className="text-sm font-medium">{t("home.recent")}</h3>
        </div>
        <EventList account={session.account} hist={hist} limit={5} />
      </section>
    </div>
  );
}

function DrillCard({ wallet }: { wallet: Wallet }) {
  const d = useDrill();
  if (d) return null;
  return (
    <section className="glass rounded-2xl p-4">
      <div className="flex items-center gap-2 text-sm font-medium">
        <GraduationCap className="size-4 text-wait" /> Practice, with fake money
      </div>
      <div className="mt-1 text-xs text-muted-foreground">Two-minute drills on testnet. Learn the duress PIN and what your guardian does, before you ever need it.</div>
      <div className="mt-3 grid grid-cols-2 gap-2">
        <Button variant="outline" size="sm" className="rounded-xl" onClick={() => startDrill("robbery", wallet)}>
          <Swords /> Robbery drill
        </Button>
        <Button variant="outline" size="sm" className="rounded-xl" onClick={() => startDrill("theft", wallet)}>
          <Smartphone /> Phone-theft drill
        </Button>
      </div>
    </section>
  );
}

function Pending({ session, snap, refresh }: { session: Session; snap?: Snapshot; refresh: () => void }) {
  const [now, setNow] = useState(Date.now() / 1000);
  const [busy, setBusy] = useState<string | null>(null);
  const { t: tr } = useI18n();
  useEffect(() => {
    const t = setInterval(() => setNow(Date.now() / 1000), 1000);
    return () => clearInterval(t);
  }, []);
  const list = snap?.pending ?? [];
  if (!list.length) return null;
  const cancel = async (id: bigint) => {
    setBusy(String(id));
    try {
      const c = await client(session.account);
      await c.cancel(session.owner, id);
      toast.success(`Transfer #${id} cancelled. The money stays with you.`);
      refresh();
    } catch (e) {
      toast.error(friendlyError(e));
    } finally {
      setBusy(null);
    }
  };
  return (
    <section>
      <h3 className="mb-2 px-1 text-sm font-medium">{tr("home.waiting")}</h3>
      <div className="space-y-3">
        {list.map((t) => {
          const total = Number(t.executable_after - t.created_at);
          const done = Math.min(1, (now - Number(t.created_at)) / total);
          return (
            <motion.div key={String(t.id)} layout initial={{ opacity: 0, y: 8 }} animate={{ opacity: 1, y: 0 }} className="glass rounded-2xl p-4">
              <div className="flex items-center justify-between">
                <div className="flex items-center gap-3">
                  <div className="grid size-10 place-items-center rounded-xl bg-wait/10 text-wait ring-1 ring-wait/30">
                    <Clock className="size-5" />
                  </div>
                  <div>
                    <div className="font-medium tabular">{usd(usd7(t.usd))} <span className="text-muted-foreground">to {short(t.to)}</span></div>
                    <div className="text-xs text-muted-foreground">#{String(t.id)} · guardian can veto until it's sent</div>
                  </div>
                </div>
                <Button variant="ghost" size="sm" onClick={() => cancel(t.id)} disabled={busy === String(t.id)}>
                  {busy === String(t.id) ? <Loader2 className="animate-spin" /> : <X />} {tr("home.cancel")}
                </Button>
              </div>
              <div className="mt-3 h-1.5 overflow-hidden rounded-full bg-white/10">
                <motion.div className="h-full rounded-full bg-wait" initial={{ width: 0 }} animate={{ width: `${done * 100}%` }} />
              </div>
              <div className="mt-1.5 flex justify-between text-[11px] text-muted-foreground tabular">
                <span>Waiting</span>
                <span>{countdown(Number(t.executable_after), now)}</span>
              </div>
            </motion.div>
          );
        })}
      </div>
    </section>
  );
}

/** Testnet Stellar Asset Contracts (deployments/testnet.json assets). */
const UNIT: Record<string, string> = {
  CDLZFC3SYJYDZT7K67VZ75HPJVIEUVNIXF47ZG2FB2RMQQVU2HHGCYSC: "XLM",
  CBIELTK6YBZJU5UP2WWQEUCYKLPU6AUNZ2BQ4WWFEIE3USCIHMXQDAMA: "USDC",
};
const EVT: Record<string, { icon: typeof Home; tone: string; title: (e: HistoryEvent) => string }> = {
  queued: { icon: Clock, tone: "wait", title: (e) => `Transfer #${e.topics[1]} queued · ${usd(usd7(e.data.usd as string))}` },
  executed: { icon: ArrowUpRight, tone: "safe", title: (e) => `Sent ${xlm(e.data.amount as string)} XLM to ${short(e.data.to as string)}${e.data.early ? " (released early)" : ""}` },
  vetoed: { icon: Ban, tone: "safe", title: (e) => `Transfer #${e.topics[1]} vetoed by guardian` },
  cancelled: { icon: Undo2, tone: "muted", title: (e) => `Transfer #${e.topics[1]} cancelled` },
  early_approved: { icon: Check, tone: "safe", title: (e) => `Guardian released #${e.topics[1]} early` },
  frozen: { icon: Snowflake, tone: "danger", title: (e) => `Frozen ${["by you", "by a guardian", "by the freeze key"][Number(e.data.by)] ?? ""}` },
  unfrozen: { icon: ShieldCheck, tone: "safe", title: () => "Unfrozen with a guardian" },
  rescued: { icon: Vault, tone: "safe", title: (e) => `Rescued ${xlm(e.data.amount as string)} XLM to your vault` },
  admin_proposed: { icon: ShieldAlert, tone: "wait", title: (e) => `Rule change #${e.topics[1]} proposed` },
  admin_vetoed: { icon: Ban, tone: "safe", title: (e) => `Rule change #${e.topics[1]} vetoed` },
  admin_applied: { icon: Check, tone: "safe", title: (e) => `Rule change #${e.topics[1]} applied` },
  limits_tightened: { icon: ShieldCheck, tone: "safe", title: () => "Limits tightened (instant)" },
  contact_removed: { icon: X, tone: "muted", title: () => "Contact removed" },
  transfer_in: {
    icon: ArrowDownLeft,
    tone: "safe",
    title: (e) => `Received ${xlm(e.data.amount as string)} ${UNIT[e.data.token as string] ?? "tokens"} from ${short(e.data.from as string)}${e.data.muxedId ? ` · deposit tag #${e.data.muxedId as string}` : ""}`,
  },
};
const toneCls: Record<string, string> = {
  safe: "bg-safe/10 text-safe ring-safe/25",
  wait: "bg-wait/10 text-wait ring-wait/25",
  danger: "bg-danger/10 text-danger ring-danger/25",
  muted: "bg-white/5 text-muted-foreground ring-white/10",
};

export function EventList({ account, hist, limit }: { account: string; hist: HistoryEvent[]; limit?: number }) {
  const rows = useMemo(() => {
    const evs = hist
      .filter((e) => EVT[e.name])
      .map((e) => ({ key: e.id, at: e.at, tx: e.tx, ...EVT[e.name]!, text: EVT[e.name]!.title(e) }));
    const local = localLog(account)
      .filter((l) => l.kind === "sent" && !hist.some((e) => e.tx === l.hash))
      .map((l) => ({ key: l.hash, at: l.at, tx: l.hash, icon: ArrowUpRight, tone: "safe", text: `Sent ${usd(l.usd)} to ${short(l.to)} (instant)` }));
    return [...evs, ...local].sort((a, b) => b.at.localeCompare(a.at)).slice(0, limit ?? 100);
  }, [hist, account, limit]);
  if (!rows.length)
    return (
      <div className="glass flex items-center gap-3 rounded-2xl p-4 text-sm text-muted-foreground">
        <ArrowDownLeft className="size-4" /> Nothing yet. Try a small payment, then a big one.
      </div>
    );
  return (
    <div className="glass divide-y divide-white/5 rounded-2xl">
      {rows.map((r) => (
        <a key={r.key} href={explorer(r.tx)} target="_blank" rel="noreferrer" className="flex items-center gap-3 px-4 py-3 hover:bg-white/[0.03]">
          <span className={cn("grid size-9 shrink-0 place-items-center rounded-xl ring-1", toneCls[r.tone])}>
            <r.icon className="size-4" />
          </span>
          <span className="min-w-0 flex-1">
            <span className="block truncate text-sm">{r.text}</span>
            <span className="text-[11px] text-muted-foreground">{new Date(r.at).toLocaleString()}</span>
          </span>
          <ExternalLink className="size-3.5 text-muted-foreground" />
        </a>
      ))}
    </div>
  );
}

function ActivityTab({ account, hist }: { account: string; hist: HistoryEvent[] }) {
  return (
    <div className="space-y-4 pb-6">
      <h2 className="font-display text-3xl">Activity</h2>
      <p className="text-sm text-muted-foreground">Every state change of your Lifeboat, read from the chain by the indexer. Tap to see it on the explorer.</p>
      <EventList account={account} hist={hist} />
    </div>
  );
}

/** Says so when the phone is offline or the network can't be reached; clears itself on reconnect.
 * Neutral wording: it's the same in the real wallet and the decoy. */
function OfflineNotice({ stale }: { stale: boolean }) {
  const [online, setOnline] = useState(() => navigator.onLine);
  useEffect(() => {
    const on = () => setOnline(true);
    const off = () => setOnline(false);
    window.addEventListener("online", on);
    window.addEventListener("offline", off);
    return () => {
      window.removeEventListener("online", on);
      window.removeEventListener("offline", off);
    };
  }, []);
  if (online && !stale) return null;
  return (
    <div role="status" className="mb-3 rounded-xl bg-wait/10 px-3 py-2 text-xs text-wait ring-1 ring-wait/30" data-testid="offline-notice">
      {online ? "Can't reach the network right now." : "You're offline."} The balance shown may be out of date until you reconnect.
    </div>
  );
}
