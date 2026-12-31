/**
 * The rest of the rulebook: guardians, scheduled payments, the heir switch,
 * alerts (push / Telegram / WhatsApp), the opt-in freeze-only key for the
 * bot and Copilot, and decoy activity. Every loosening change goes through
 * the 48h path; removing things is instant.
 */
import { useEffect, useState } from "react";
import { motion } from "framer-motion";
import { Bell, BellRing, Bot, CalendarClock, Copy, HeartPulse, Loader2, MessageCircle, QrCode, Snowflake, Trash2, UserMinus, UserPlus, Users, Wand2 } from "lucide-react";
import { QRCodeSVG } from "qrcode.react";
import { toast } from "sonner";
import { DAY, signConsent, type Schedule } from "@lifeboat/sdk";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Switch } from "@/components/ui/switch";
import { api, API, client, env, freezeKey, guardianKey, usePoll, vaultClient, type Session, type Snapshot, type Wallet } from "@/lib/lifeboat";
import { countdown, explorer, short, usd, xlm } from "@/lib/format";
import { friendlyError } from "@/lib/errors";
import { pushState, pushSupported, subscribePush, unsubscribePush } from "@/lib/push";
import { hex, passkeySigner, unhex } from "@/lib/passkey";
import { cn } from "@/lib/utils";

export function Section({ icon: Icon, title, desc, children, tone = "safe" }: { icon: typeof Bell; title: string; desc: string; children?: React.ReactNode; tone?: "safe" | "wait" | "danger" }) {
  const cls = { safe: "text-safe bg-safe/10 ring-safe/25", wait: "text-wait bg-wait/10 ring-wait/25", danger: "text-danger bg-danger/10 ring-danger/25" }[tone];
  return (
    <motion.section initial={{ opacity: 0, y: 8 }} animate={{ opacity: 1, y: 0 }} className="glass rounded-3xl p-5">
      <div className="flex gap-4">
        <div className={`grid size-10 shrink-0 place-items-center rounded-xl ring-1 ${cls}`}>
          <Icon className="size-5" />
        </div>
        <div className="min-w-0 flex-1">
          <div className="font-medium">{title}</div>
          <div className="mt-0.5 text-sm text-muted-foreground">{desc}</div>
          {children && <div className="mt-4">{children}</div>}
        </div>
      </div>
    </motion.section>
  );
}

type Run = (key: string, fn: () => Promise<{ hash: string }>, ok: string) => Promise<void>;
export function useRun(refresh: () => void): [string | null, Run] {
  const [busy, setBusy] = useState<string | null>(null);
  const run: Run = async (key, fn, ok) => {
    setBusy(key);
    try {
      const r = await fn();
      toast.success(ok, { action: { label: "Explorer", onClick: () => window.open(explorer(r.hash)) } });
      refresh();
    } catch (e) {
      toast.error(friendlyError(e));
    } finally {
      setBusy(null);
    }
  };
  return [busy, run];
}

const isAddr = (a: string) => /^[GC][A-Z2-7]{55}$/.test(a);
const toBytes = (v: unknown) => (v instanceof Uint8Array ? v : new Uint8Array(v as ArrayLike<number>));

// ---- guardians ------------------------------------------------------------------------------

export function GuardiansSection({ session, refresh, retired = [] }: { session: Session; refresh: () => void; retired?: string[] }) {
  const [busy, run] = useRun(refresh);
  const [key, setKey] = useState("");
  const [invite, setInvite] = useState(false);
  const cfg = usePoll(async () => (await client(session.account)).config() as Promise<{ guardians: Uint8Array[] }>, [session.account], 15000);
  const mine = hex(session.guardian.keyHash);
  const gs = (cfg.data?.guardians ?? []).map((g) => hex(toBytes(g)));
  const link = `${window.location.origin}/join?account=${session.account}`;
  const validKey = /^[0-9a-f]{64}$/i.test(key.trim());

  return (
    <Section icon={Users} title={`Guardians (${gs.length || "…"})`} desc="Any one guardian can veto, freeze or rescue to your vault. None can choose where your money goes. Adding one waits 48h; removing one waits 7 days and that guardian can't block it.">
      <div className="space-y-2">
        {gs.map((g, i) => (
          <div key={g} className="flex items-center justify-between rounded-xl bg-black/20 px-3 py-2">
            <div className="text-xs">
              <span className="font-mono">{g.slice(0, 10)}…{g.slice(-6)}</span>
              <span className="ml-2 text-muted-foreground">{g === mine ? "this device (practice)" : retired.includes(g) ? "old practice guardian: key deleted, removal pending (7 days), protects nothing" : `guardian ${i + 1}`}</span>
            </div>
            {gs.length > 1 && (
              <Button
                variant="ghost"
                size="sm"
                disabled={!!busy}
                onClick={() => run(`rm${g}`, async () => (await client(session.account)).propose(session.owner, { type: "RemoveGuardian", keyHash: unhex(g) }), "Removal proposed. It applies in 7 days; the removed guardian can't veto it.")}
              >
                {busy === `rm${g}` ? <Loader2 className="animate-spin" /> : <UserMinus />}
              </Button>
            )}
          </div>
        ))}
      </div>
      {gs.length > 0 && gs.every((g) => g === mine || retired.includes(g)) && (
        <div className="mt-2 text-[11px] text-danger" data-testid="no-independent-guardian">
          No independent guardian yet: every guardian key here is on this phone or deleted, so nobody else can veto or rescue. Invite someone you trust.
        </div>
      )}
      {gs.length === 1 && <div className="mt-2 text-[11px] text-wait">With one guardian, transfers over $1,000 can never be released early. Add a second guardian to allow it.</div>}
      <div className="mt-3 flex gap-2">
        <Button variant="outline" className="h-10 flex-1 rounded-xl" onClick={() => setInvite((v) => !v)}>
          <QrCode /> Invite
        </Button>
      </div>
      {invite && (
        <motion.div initial={{ opacity: 0, height: 0 }} animate={{ opacity: 1, height: "auto" }} className="mt-3 overflow-hidden">
          <div className="flex flex-col items-center gap-3 rounded-2xl bg-black/20 p-4 text-center">
            <div className="rounded-2xl bg-white p-3">
              <QRCodeSVG value={link} size={150} title="Guardian invite QR code" role="img" />
            </div>
            <div className="text-xs text-muted-foreground">Your guardian opens this on their own phone. Their key is made there and never leaves it; they send you back its fingerprint.</div>
            <Button
              variant="ghost"
              size="sm"
              onClick={() => {
                void navigator.clipboard.writeText(link);
                toast.success("Invite link copied");
              }}
            >
              <Copy /> Copy link
            </Button>
          </div>
          <div className="mt-3 flex gap-2">
            <Input value={key} onChange={(e) => setKey(e.target.value.trim())} placeholder="Guardian's key fingerprint (64 hex)" className="h-10 rounded-xl font-mono text-[11px]" />
            <Button
              className="h-10 shrink-0 rounded-xl"
              disabled={!validKey || !!busy || gs.includes(key.toLowerCase())}
              onClick={() => run("addg", async () => (await client(session.account)).propose(session.owner, { type: "AddGuardian", keyHash: unhex(key.toLowerCase()) }), "Guardian proposed. Active in 48h unless vetoed.")}
            >
              {busy === "addg" ? <Loader2 className="animate-spin" /> : <UserPlus />} Add (48h)
            </Button>
          </div>
        </motion.div>
      )}
    </Section>
  );
}

// ---- scheduled payments -------------------------------------------------------------------------

export function SchedulesSection({ session, snap, refresh }: { session: Session; snap?: Snapshot; refresh: () => void }) {
  const [busy, run] = useRun(refresh);
  const [to, setTo] = useState("");
  const [amt, setAmt] = useState("");
  const [days, setDays] = useState("30");
  const list = usePoll(async () => (await client(session.account)).schedules() as Promise<Schedule[]>, [session.account], 15000);
  const usdAmt = snap?.priceUsd && Number(amt) ? Number(amt) * snap.priceUsd : null;

  return (
    <Section icon={CalendarClock} tone="wait" title="Scheduled payments" desc="Rent, school fees, a monthly allowance. Setting one up waits 48h (guardians can veto); after that it pays on time without waiting. Cancelling is instant. A freeze pauses them.">
      <div className="space-y-2">
        {(list.data ?? []).map((s) => (
          <div key={String(s.id)} className="flex items-center justify-between rounded-xl bg-black/20 px-3 py-2 text-xs">
            <div>
              <div className="font-medium">{xlm(s.spec.amount)} XLM → {short(s.spec.to)}</div>
              <div className="text-muted-foreground">every {Number(s.spec.interval) / 86400}d · next {countdown(Number(s.next_due))}</div>
            </div>
            <Button variant="ghost" size="sm" disabled={!!busy} onClick={() => run(`cs${s.id}`, async () => (await client(session.account)).cancelSchedule(session.owner, s.id), "Scheduled payment cancelled.")}>
              {busy === `cs${s.id}` ? <Loader2 className="animate-spin" /> : <Trash2 />}
            </Button>
          </div>
        ))}
        {list.data?.length === 0 && <div className="text-xs text-muted-foreground">None yet.</div>}
      </div>
      <div className="mt-3 grid grid-cols-2 gap-2 min-[400px]:grid-cols-[1fr_88px_64px]">
        <Input aria-label="Pay to (Stellar address)" value={to} onChange={(e) => setTo(e.target.value.trim())} placeholder="Pay to (G…/C…)" className="col-span-2 h-10 rounded-xl font-mono text-[11px] min-[400px]:col-span-1" />
        <Input aria-label="Amount in XLM" inputMode="decimal" value={amt} onChange={(e) => setAmt(e.target.value.replace(/[^0-9.]/g, ""))} placeholder="XLM" className="h-10 rounded-xl" />
        <Input aria-label="Every how many days" inputMode="numeric" value={days} onChange={(e) => setDays(e.target.value.replace(/[^0-9]/g, ""))} placeholder="days" className="h-10 rounded-xl" />
      </div>
      <div className="mt-1 flex justify-between text-[11px] text-muted-foreground">
        <span>{usdAmt != null && `≈ ${usd(usdAmt)} each time`}</span>
        <span>every {days || "?"} days</span>
      </div>
      <Button
        variant="secondary"
        className="mt-2 h-10 w-full rounded-xl"
        disabled={!isAddr(to) || !(Number(amt) > 0) || !(Number(days) >= 1) || !!busy}
        onClick={async () => {
          const { cfg } = await env();
          await run(
            "sched",
            async () =>
              (await client(session.account)).propose(session.owner, {
                type: "AddSchedule",
                spec: { asset: cfg.assets.XLM, to, amount: BigInt(Math.round(Number(amt) * 1e7)), interval: BigInt(Number(days)) * DAY },
              }),
            "Scheduled payment proposed. It starts in 48h unless a guardian vetoes it.",
          );
        }}
      >
        {busy === "sched" ? <Loader2 className="animate-spin" /> : <CalendarClock />} Propose (48h)
      </Button>
    </Section>
  );
}

// ---- inheritance ----------------------------------------------------------------------------

export function HeirSection({ session, snap, refresh, wallet }: { session: Session; snap?: Snapshot; refresh: () => void; wallet?: Wallet }) {
  const [busy, run] = useRun(refresh);
  const [heir, setHeir] = useState("");
  const cfg = usePoll(async () => (await client(session.account)).config() as Promise<{ heir?: string | null }>, [session.account], 20000);
  // The vault keeps its own heir. Its 180-day clock follows this account once
  // the vault is linked to it; vaults from before linking existed (or never
  // linked) only count their own owner-signed actions.
  const vault = usePoll(
    async () => {
      if (!session.vault) return null;
      const v = await vaultClient(session.vault);
      const [c, last] = await Promise.all([v.config() as Promise<{ heir?: string | null }>, v.lastActivity()]);
      // `account` is missing on older vault contracts: they can't link.
      const linked = await v.linkedAccount().then((a) => (a ? String(a) : null), () => undefined);
      return { heir: c.heir ?? null, last: Number(last), linked };
    },
    [session.vault, busy],
    20000,
  );
  const vaultIdle = vault.data?.last ? Math.floor((Date.now() / 1000 - vault.data.last) / 86400) : null;
  const accountHeir = cfg.data?.heir ?? null;
  const vaultBehind = !!session.vault && !!vault.data && !!accountHeir && vault.data.heir !== accountHeir;
  const vaultLinked = !!vault.data?.linked && vault.data.linked === session.account;
  const canLink = !!session.vault && !!vault.data && vault.data.linked !== undefined && !vaultLinked && !!wallet?.passkey;
  const claim = snap?.status.inheritance_after;
  const last = Number(snap?.status.last_owner_activity ?? 0);
  const idleDays = last ? Math.floor((Date.now() / 1000 - last) / 86400) : null;

  return (
    <Section icon={HeartPulse} title="If something happens to me" desc="After 180 days with no activity from you, a guardian can start a transfer to your heir. It then waits 30 days and you can stop it. Your vault has its own switch and its own heir; once it's linked, using your Lifeboat keeps its clock fresh too.">
      <div className="rounded-xl bg-black/20 px-3 py-2 text-xs">
        <div>Heir: {cfg.data?.heir ? <span className="font-mono">{short(cfg.data.heir, 6)}</span> : <span className="text-muted-foreground">not set</span>}</div>
        <div className="text-muted-foreground">Last activity: {idleDays == null ? "…" : idleDays === 0 ? "today" : `${idleDays} days ago`}</div>
        {!!session.vault && (
          <div className="mt-1 text-muted-foreground">
            Vault heir: {vault.data?.heir ? <span className="font-mono">{short(vault.data.heir, 6)}</span> : "not set"} · vault clock: {vaultIdle == null ? "…" : vaultIdle === 0 ? "today" : `${vaultIdle} days ago`}
            {vaultLinked && <span> (follows your Lifeboat)</span>}
          </div>
        )}
      </div>
      {canLink && (
        <div className="mt-3 rounded-xl bg-wait/10 p-3 text-xs ring-1 ring-wait/30">
          <div className="font-medium text-wait">Your vault doesn't see you using Lifeboat</div>
          <div className="text-muted-foreground">Until it's linked, only "I'm still here" resets the vault's clock. Link it once and everyday use counts. Linking can only delay the vault's switch, never bring it forward.</div>
          <Button size="sm" variant="secondary" className="mt-2" disabled={!!busy} onClick={() => run("vlink", async () => (await vaultClient(session.vault)).linkAccount(passkeySigner(wallet!.passkey), session.account), "Linked. Using your Lifeboat now keeps your vault's clock fresh.")}>
            {busy === "vlink" && <Loader2 className="animate-spin" />} Link my vault to this Lifeboat
          </Button>
        </div>
      )}
      {vaultBehind && (
        <div className="mt-3 rounded-xl bg-wait/10 p-3 text-xs ring-1 ring-wait/30">
          <div className="font-medium text-wait">Your vault doesn't have this heir yet</div>
          <div className="text-muted-foreground">Money rescued to the vault would not reach your heir. Changing the vault's heir needs your Recovery Kit and your passkey.</div>
          {wallet?.recoverySeed ? (
            <Button size="sm" variant="secondary" className="mt-2" disabled={!!busy} onClick={() => run("vheir", async () => (await vaultClient(session.vault)).setHeir(guardianKey(wallet.recoverySeed), passkeySigner(wallet.passkey), accountHeir), "Your vault now pays the same heir.")}>
              {busy === "vheir" && <Loader2 className="animate-spin" />} Give the vault the same heir
            </Button>
          ) : (
            <div className="mt-1 text-muted-foreground">Your Recovery Kit isn't on this phone: use it with the Lifeboat CLI or your guardian's help.</div>
          )}
        </div>
      )}
      {claim != null && (
        <div className="mt-3 rounded-xl bg-danger/10 p-3 text-xs ring-1 ring-danger/30">
          <div className="font-medium text-danger">A guardian started the inheritance switch</div>
          <div className="text-muted-foreground">It pays your heir in {countdown(Number(claim))} unless you stop it.</div>
          <Button size="sm" variant="destructive" className="mt-2" disabled={!!busy} onClick={() => run("vi", async () => (await client(session.account)).vetoInheritance(session.owner), "Stopped. Your funds stay with you.")}>
            {busy === "vi" && <Loader2 className="animate-spin" />} I'm alive: stop it
          </Button>
        </div>
      )}
      <div className="mt-3 flex gap-2">
        <Input value={heir} onChange={(e) => setHeir(e.target.value.trim())} placeholder="Heir address (G…/C…)" className="h-10 rounded-xl font-mono text-[11px]" />
        <Button variant="secondary" className="h-10 shrink-0 rounded-xl" disabled={!isAddr(heir) || !!busy} onClick={() => run("heir", async () => (await client(session.account)).propose(session.owner, { type: "SetHeir", heir }), "Heir proposed. It takes effect in 48h unless vetoed.")}>
          {busy === "heir" && <Loader2 className="animate-spin" />} Set (48h)
        </Button>
      </div>
      <Button variant="ghost" size="sm" className="mt-2 w-full" disabled={!!busy} onClick={() =>
          run(
            "hb",
            async () => {
              const r = await (await client(session.account)).heartbeat(session.owner);
              // A linked vault reads the account's clock; an unlinked one needs its own heartbeat.
              if (session.vault && wallet?.passkey && !vaultLinked) return (await vaultClient(session.vault)).heartbeat(passkeySigner(wallet.passkey));
              return r;
            },
            "Noted: you're active. Your 180-day clock restarts, for your vault too.",
          )
        }
      >
        {busy === "hb" && <Loader2 className="animate-spin" />} I'm still here (reset the clock)
      </Button>
    </Section>
  );
}

// ---- alerts ----------------------------------------------------------------------------------

export function AlertsSection({ session, role = "owner" }: { session: Session; role?: "owner" | "guardian" }) {
  const [push, setPush] = useState<boolean | null>(null);
  const [busy, setBusy] = useState(false);
  const [health, setHealth] = useState<{ telegram?: boolean; whatsapp?: boolean; push?: boolean } | null>(null);
  const [bot, setBot] = useState<string | null>(null);
  useEffect(() => {
    void pushState().then((s) => setPush(Boolean(s)));
    void fetch(`${API}/health`).then((r) => r.json()).then(setHealth).catch(() => {});
    void env().then((e) => setBot(e.cfg.telegramBot)).catch(() => {});
  }, []);
  const toggle = async (on: boolean) => {
    setBusy(true);
    try {
      if (on) await subscribePush(session.account, role);
      else await unsubscribePush();
      setPush(on);
      toast.success(on ? "This device will get an alert for every queued transfer, rule change and freeze." : "Push alerts off on this device.");
    } catch (e) {
      toast.error((e as Error).message);
    } finally {
      setBusy(false);
    }
  };
  const cmd = `watch ${session.account}`;
  return (
    <Section icon={Bell} title="Alerts on every device" desc="Every queued transfer, rule change, freeze and recovery attempt reaches your guardians and your own other devices, so a thief's moves are seen at once.">
      <div className="flex items-center justify-between rounded-xl bg-black/20 px-3 py-2.5">
        <span className="flex items-center gap-2 text-sm">
          <BellRing className="size-4 text-safe" /> Push on this device
        </span>
        {pushSupported() && health?.push !== false ? (
          <Switch aria-label="Push on this device" checked={!!push} disabled={busy || push == null} onCheckedChange={toggle} />
        ) : (
          <span className="text-[11px] text-muted-foreground">not supported here</span>
        )}
      </div>
      <div className="mt-2 rounded-xl bg-black/20 px-3 py-2.5 text-xs">
        <div className="flex items-center gap-2 text-sm">
          <MessageCircle className="size-4 text-safe" /> Telegram or WhatsApp
        </div>
        <div className="mt-1.5 break-all font-mono text-[11px]">/{cmd}</div>
        <div className="mt-1.5 text-muted-foreground">
          {bot ? (
            <>
              Send it to{" "}
              <a className="inline-flex min-h-6 items-center px-0.5 text-safe" href={`https://t.me/${bot}?start=${encodeURIComponent(cmd.replace(" ", "_"))}`} target="_blank" rel="noreferrer">
                @{bot}
              </a>
              {health?.whatsapp ? " or to the Lifeboat WhatsApp number." : "."}
            </>
          ) : (
            `Send it to the Lifeboat bot${health?.whatsapp ? " on WhatsApp" : ""} once the backend runs with a bot token.`
          )}{" "}
          This only sends alerts. To freeze from a chat, link it with a one-time code below.
        </div>
      </div>
    </Section>
  );
}

// ---- freeze-only key for the bot / Copilot ---------------------------------------------------------

export function FreezeBotSection({ session, wallet }: { session: Session; wallet: Wallet }) {
  const [st, setSt] = useState<{ chatFreeze: boolean; copilotAutoFreeze: boolean } | null>(null);
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    void fetch(`${API}/freezekey/${session.account}`).then((r) => r.json()).then(setSt).catch(() => {});
  }, [session.account]);
  const set = async (chat: boolean, copilot: boolean) => {
    setBusy(true);
    try {
      const r = chat || copilot ? await api(`/freezekey/optin`, { account: session.account, seed: wallet.freezeSeed, copilot }) : await api(`/freezekey/optout`, { account: session.account, seed: wallet.freezeSeed });
      if ((r as { error?: string }).error) throw new Error((r as { error: string }).error);
      setSt(r as typeof st);
    } catch (e) {
      toast.error((e as Error).message);
    } finally {
      setBusy(false);
    }
  };
  const [link, setLink] = useState<{ telegram: string | null; whatsapp: string } | null>(null);
  const makeLink = async () => {
    setBusy(true);
    try {
      setLink(await api<{ telegram: string | null; whatsapp: string }>(`/freezekey/link`, { account: session.account, seed: wallet.freezeSeed }));
    } catch (e) {
      toast.error((e as Error).message);
    } finally {
      setBusy(false);
    }
  };
  return (
    <Section icon={Snowflake} tone="danger" title="Let the bot and Copilot freeze for me" desc="Opt-in. The backend gets your freeze-only key: it can freeze, and nothing else. It can't move a cent; unfreezing still needs you plus a guardian.">
      <div className="space-y-2">
        <div className="flex items-center justify-between rounded-xl bg-black/20 px-3 py-2.5 text-sm">
          <span className="flex items-center gap-2">
            <MessageCircle className="size-4 text-danger" /> /freeze from Telegram or WhatsApp
          </span>
          <Switch aria-label="/freeze from Telegram or WhatsApp" checked={!!st?.chatFreeze} disabled={busy || !st} onCheckedChange={(v: boolean) => set(v, v ? !!st?.copilotAutoFreeze : false)} />
        </div>
        <div className="flex items-center justify-between rounded-xl bg-black/20 px-3 py-2.5 text-sm">
          <span className="flex items-center gap-2">
            <Bot className="size-4 text-danger" /> Copilot freezes at risk ≥ 85
          </span>
          <Switch aria-label="Copilot freezes at risk 85 or more" checked={!!st?.copilotAutoFreeze} disabled={busy || !st} onCheckedChange={(v: boolean) => set(v || !!st?.chatFreeze, v)} />
        </div>
        {st?.chatFreeze && (
          <div className="rounded-xl bg-black/20 px-3 py-2.5 text-xs">
            <div className="text-muted-foreground">
              Watching an account only sends alerts: anyone can watch a public address. Only a chat you link here can freeze. Each code works once, for 24 hours.
            </div>
            {link ? (
              <div className="mt-2 space-y-1" data-testid="freeze-link">
                {link.telegram && (
                  <a className="block text-safe" href={link.telegram} target="_blank" rel="noreferrer">
                    Open in Telegram to link that chat
                  </a>
                )}
                <div>
                  WhatsApp: send <span className="font-mono">{link.whatsapp}</span>
                </div>
              </div>
            ) : (
              <Button size="sm" variant="outline" className="mt-2" disabled={busy} onClick={makeLink}>
                Link a chat for /freeze
              </Button>
            )}
          </div>
        )}
      </div>
    </Section>
  );
}

// ---- keeper / decoy activity -------------------------------------------------------------------

export function KeeperSwitch({ account, wallet }: { account: string; wallet: Wallet }) {
  const [on, setOn] = useState<boolean | null>(null);
  useEffect(() => {
    void fetch(`${API}/keeper/${account}`).then((r) => r.json()).then((j) => setOn(Boolean(j.autoExecute))).catch(() => setOn(false));
  }, [account]);
  return (
    <Switch
      aria-label="Auto-execute transfers whose wait is over (keeper)"
      checked={!!on}
      disabled={on == null}
      onCheckedChange={async (v: boolean) => {
        try {
          // Signed on this phone with the freeze-only key; the key stays here.
          if (!wallet.freezeSeed) throw new Error("This phone has no freeze-only key to sign with. Set one in Settings first.");
          await api(`/keeper/${v ? "optin" : "optout"}`, signConsent(freezeKey(wallet), account, v ? "keeper:on" : "keeper:off"));
          setOn(v);
        } catch (e) {
          toast.error((e as Error).message);
        }
      }}
    />
  );
}

export function DecoyActivity({ wallet }: { wallet: Wallet }) {
  const [on, setOn] = useState<boolean | null>(null);
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    void fetch(`${API}/keeper/${wallet.decoy}`).then((r) => r.json()).then((j) => setOn(Boolean(j.decoyActivity))).catch(() => setOn(false));
  }, [wallet.decoy]);
  const set = async (v: boolean) => {
    setBusy(true);
    try {
      await api(`/decoy/${v ? "optin" : "optout"}`, { account: wallet.decoy, seed: wallet.decoySeed });
      setOn(v);
      if (v) toast.success("The decoy will get small top-ups and spends every few hours, so its history looks lived-in.");
    } catch (e) {
      toast.error((e as Error).message);
    } finally {
      setBusy(false);
    }
  };
  const tick = async () => {
    setBusy(true);
    try {
      const r = await api<{ hashes: string[] }>(`/decoy/tick`, { account: wallet.decoy });
      toast.success(`Added ${r.hashes.length} ordinary-looking transactions to the decoy.`);
    } catch (e) {
      toast.error((e as Error).message);
    } finally {
      setBusy(false);
    }
  };
  return (
    <div className="mt-3 rounded-xl bg-black/20 px-3 py-2.5">
      <div className="flex items-center justify-between text-sm">
        <span className="flex items-center gap-2">
          <Wand2 className="size-4 text-danger" /> Make the decoy look lived-in
        </span>
        <Switch aria-label="Make the decoy look lived-in" checked={!!on} disabled={busy || on == null} onCheckedChange={set} />
      </div>
      <div className={cn("mt-1 text-[11px] text-muted-foreground")}>
        An empty history looks fake. The keeper tops it up from its own source (not your main account, so there's no on-chain link) and makes small spends.
      </div>
      {on && (
        <Button variant="ghost" size="sm" className="mt-1" disabled={busy} onClick={tick}>
          {busy && <Loader2 className="animate-spin" />} Add some activity now
        </Button>
      )}
    </div>
  );
}

