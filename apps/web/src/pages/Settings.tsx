import { useEffect, useState } from "react";
import { motion } from "framer-motion";
import { Bot, Clock, Loader2, RotateCcw, ShieldCheck, Siren, Snowflake, TrendingDown, UserPlus, Vault } from "lucide-react";
import { OwnerProposals } from "@/components/proposals";
import { AlertsSection, DecoyActivity, FreezeBotSection, GuardiansSection, HeirSection, KeeperSwitch, SchedulesSection } from "./Protection";
import { toast } from "sonner";
import { scval as sv } from "@lifeboat/sdk";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { ACCOUNT_WASM_V032, contractCodeHash, client, env, freezeKeyActive, usePoll, guardianKey, isPractice, leavePractice, rearmDuress, vaultClient, xlmFor, type RearmStep, type Session, type Snapshot, type Wallet } from "@/lib/lifeboat";
import { passkeySigner } from "@/lib/passkey";
import { contractLink, explorer, short, usd, xlm } from "@/lib/format";
import { friendlyError } from "@/lib/errors";
import { LANGS, setLang, setParentMode, useI18n } from "@/lib/i18n";
import { Switch } from "@/components/ui/switch";
import { Languages } from "lucide-react";

type RawLimits = Record<"instant_cap" | "contact_cap" | "tier1_max" | "tier2_max" | "delay1" | "delay2" | "delay3" | "two_guardian_above", bigint>;
const toLimits = (l: RawLimits): sv.Limits => ({
  instantCap: BigInt(l.instant_cap),
  contactCap: BigInt(l.contact_cap),
  tier1Max: BigInt(l.tier1_max),
  tier2Max: BigInt(l.tier2_max),
  delay1: BigInt(l.delay1),
  delay2: BigInt(l.delay2),
  delay3: BigInt(l.delay3),
  twoGuardianAbove: BigInt(l.two_guardian_above),
});

function Row({ icon: Icon, title, desc, children, tone = "safe" }: { icon: typeof Clock; title: string; desc: string; children?: React.ReactNode; tone?: "safe" | "wait" | "danger" }) {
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

export default function Settings({ session, wallet, snap, refresh, onReset, onWallet, prefillContact }: { session: Session; wallet: Wallet; snap?: Snapshot; refresh: () => void; onReset: () => void; onWallet?: (w: Wallet) => void; prefillContact?: string | null }) {
  const [limits, setLimits] = useState<sv.Limits | null>(null);
  const [cap, setCap] = useState("");
  const [contact, setContact] = useState(prefillContact ?? "");
  const [busy, setBusy] = useState<string | null>(null);
  const [vaultBal, setVaultBal] = useState<bigint | null>(null);
  const [vaultGuardianPath, setVaultGuardianPath] = useState(false);
  const [kit, setKit] = useState("");
  const [kitStart, setKitStart] = useState("");
  const practice = isPractice(wallet);
  /** The recovery key: on this device only in practice mode; otherwise typed from the paper kit, used once, never stored. */
  const recoveryKey = () => {
    const k = wallet.recoverySeed || kit.replace(/\s+/g, "").toLowerCase();
    if (!/^[0-9a-f]{64}$/.test(k)) throw new Error("Type the 64 characters of your Recovery Kit.");
    return guardianKey(k);
  };
  const { t, lang, parent } = useI18n();

  useEffect(() => {
    void (async () => {
      const c = await client(session.account);
      const cfg = (await c.config()) as { limits: RawLimits };
      setLimits(toLimits(cfg.limits));
      const e = await env();
      if (session.vault) {
        setVaultBal(BigInt((await e.chain.read(e.cfg.relayer, e.cfg.assets.XLM, "balance", [sv.addr(session.vault)])) as bigint));
        const vc = (await (await vaultClient(session.vault)).config()) as { recovery_with_guardian?: boolean };
        setVaultGuardianPath(Boolean(vc.recovery_with_guardian));
      }
    })().catch(() => {});
  }, [session.account, session.vault, snap?.status.frozen, snap?.balance]);

  const run = async (key: string, fn: () => Promise<{ hash: string }>, ok: string) => {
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

  const capUsd = limits ? Number(limits.instantCap) / 1e7 : session.instantCapUsd;
  const newCap = Number(cap);

  return (
    <div className="space-y-4 pb-6">
      <div>
        <h2 className="font-display text-3xl">Rules</h2>
        <p className="mt-1 text-sm text-muted-foreground">Tighten instantly, loosen slowly. Anything that weakens your protection waits and your guardian can veto it.</p>
      </div>

      <OwnerProposals session={session} refresh={refresh} />

      <Row icon={Languages} title={t("settings.language")} desc={t("settings.mt")}>
        <div className="flex flex-wrap gap-2">
          {LANGS.map((x) => (
            <button key={x.k} onClick={() => setLang(x.k)} className={x.k === lang ? "rounded-full bg-safe/15 px-3 py-1.5 text-sm text-safe ring-1 ring-safe/40" : "rounded-full px-3 py-1.5 text-sm ring-1 ring-white/15 hover:bg-white/5"}>
              {x.l}
            </button>
          ))}
        </div>
        <div className="mt-4 flex items-center justify-between rounded-xl bg-black/20 px-3 py-2.5">
          <div>
            <div className="text-sm">{t("settings.parent")}</div>
            <div className="text-[11px] text-muted-foreground">{t("settings.parentDesc")}</div>
          </div>
          <Switch aria-label={t("settings.parent")} checked={parent} onCheckedChange={(v: boolean) => setParentMode(v)} />
        </div>
      </Row>

      {snap?.status.frozen && session.mode === "owner" && !wallet.recovered && (
        <Row icon={Snowflake} tone="danger" title="Unfreeze" desc="Needs your passkey plus a guardian signature. Early release stays blocked for 24h afterwards.">
          <Button
            className="w-full"
            disabled={busy === "unfreeze"}
            onClick={() => run("unfreeze", async () => (await client(session.account)).unfreeze(session.guardian, session.owner), "Unfrozen with your guardian.")}
          >
            {busy === "unfreeze" && <Loader2 className="animate-spin" />} Unfreeze with guardian
          </Button>
        </Row>
      )}

      <Row icon={TrendingDown} title={`Instant limit: ${usd(capUsd, 0)} a day`} desc="Lowering it takes effect now. Raising it waits 48 hours.">
        <div className="flex gap-2">
          <Input inputMode="decimal" placeholder={`New limit, e.g. ${Math.max(1, Math.floor(capUsd / 2))}`} value={cap} onChange={(e) => setCap(e.target.value.replace(/[^0-9.]/g, ""))} className="h-10 rounded-xl" />
          <Button
            className="h-10 shrink-0 rounded-xl"
            disabled={!limits || !(newCap > 0) || !!busy}
            onClick={() => {
              const l = { ...limits!, instantCap: BigInt(Math.round(newCap * 1e7)) };
              if (newCap <= capUsd) return run("cap", async () => (await client(session.account)).tighten(session.owner, l), `Instant limit is now ${usd(newCap, 0)}. Effective immediately.`);
              return run("cap", async () => (await client(session.account)).propose(session.owner, { type: "SetLimits", limits: l }), `Raising to ${usd(newCap, 0)} takes effect in 48h. Your guardian was notified.`);
            }}
          >
            {busy === "cap" ? <Loader2 className="animate-spin" /> : newCap > capUsd ? <Clock /> : <ShieldCheck />}
            {newCap > capUsd ? "Propose (48h)" : "Tighten now"}
          </Button>
        </div>
      </Row>

      <Row icon={UserPlus} tone="wait" title="Add a trusted contact" desc={`Contacts get a higher instant limit after a 24h wait. Your guardian is told and can veto.`}>
        <div className="flex gap-2">
          <Input placeholder="G… address" value={contact} onChange={(e) => setContact(e.target.value.trim())} className="h-10 rounded-xl font-mono text-xs" />
          <Button
            variant="secondary"
            className="h-10 shrink-0 rounded-xl"
            disabled={!/^[GC][A-Z2-7]{55}$/.test(contact) || !!busy}
            onClick={() => run("contact", async () => (await client(session.account)).propose(session.owner, { type: "AddContact", contact }), "Contact proposed. Active in 24h unless vetoed.")}
          >
            {busy === "contact" && <Loader2 className="animate-spin" />} Propose
          </Button>
        </div>
      </Row>

      {session.mode === "owner" && !!session.vault && (!!wallet.recoverySeed || wallet.practice === false) && (
        <Row icon={Vault} title="Your vault" desc={`Rescues land here, and only here. It opens with your offline recovery key plus your passkey${vaultGuardianPath ? ", or plus one guardian if your passkey is gone" : ""}. ${short(session.vault, 6)}`}>
          <div className="flex items-center justify-between rounded-2xl bg-black/20 p-3">
            <div>
              <div className="text-xs text-muted-foreground">In the vault</div>
              <div className="font-display text-2xl tabular">{vaultBal == null ? "…" : `${xlm(vaultBal)} XLM`}</div>
            </div>
            <Button
              variant="outline"
              disabled={!vaultBal || !!busy}
              onClick={() =>
                run(
                  "vault",
                  async () => (await vaultClient(session.vault)).withdraw(recoveryKey(), passkeySigner(wallet.passkey), (await env()).cfg.assets.XLM, session.account, vaultBal!),
                  "Withdrawn from the vault with two keys.",
                )
              }
            >
              {busy === "vault" && <Loader2 className="animate-spin" />} Withdraw
            </Button>
          </div>
          {!wallet.recoverySeed && (
            <Input placeholder="Recovery Kit (64 characters, from paper)" value={kit} onChange={(e) => setKit(e.target.value)} className="mt-2 h-10 rounded-xl font-mono text-xs" autoComplete="off" spellCheck={false} />
          )}
          {vaultGuardianPath && practice && (
            <Button
              variant="ghost"
              size="sm"
              className="mt-2 w-full"
              disabled={!vaultBal || !!busy}
              onClick={() =>
                run(
                  "vaultg",
                  async () => (await vaultClient(session.vault)).withdrawWithGuardian(guardianKey(wallet.recoverySeed), guardianKey(wallet.guardianSeed), (await env()).cfg.assets.XLM, session.account, vaultBal!),
                  "Withdrawn with your Recovery Kit and a guardian. No passkey needed.",
                )
              }
            >
              {busy === "vaultg" && <Loader2 className="animate-spin" />} Passkey gone? Recovery Kit + guardian
            </Button>
          )}
          <div className="mt-2 text-[11px] text-muted-foreground">
            {practice
              ? "Practice mode keeps the recovery key and the guardian key on this device so you can try both ways. Leave practice mode below to delete them from this phone."
              : "This phone holds no recovery key and no guardian key. The vault opens with your paper Recovery Kit plus your passkey."}
          </div>
        </Row>
      )}

      {session.mode === "owner" && practice && (
        <Row icon={ShieldCheck} tone="wait" title="Leave practice mode" desc="Practice mode keeps every role on this phone so one person can try it all. For real use, your guardian holds the guardian key on their own phone and your Recovery Kit lives on paper. This deletes both from this phone, for good.">
          <ol className="mb-2 list-decimal space-y-0.5 pl-5 text-xs text-muted-foreground">
            <li>Invite a guardian above. They join on their own phone, and the change applies after 48h.</li>
            <li>Type the first 8 characters of your Recovery Kit, to show it's written down.</li>
            <li>This phone's practice guardian is proposed for removal (7 days, it can't veto), and its key and the recovery key are deleted here now.</li>
          </ol>
          <div className="flex gap-2">
            <Input placeholder="First 8 characters of your Recovery Kit" value={kitStart} onChange={(e) => setKitStart(e.target.value)} className="h-10 rounded-xl font-mono text-xs" autoComplete="off" spellCheck={false} />
            <Button
              variant="secondary"
              className="h-10 shrink-0 rounded-xl"
              data-testid="leave-practice"
              disabled={kitStart.trim().length < 8 || !!busy}
              onClick={() =>
                run(
                  "leave",
                  async () => {
                    const r = await leavePractice(wallet, session.owner, kitStart);
                    onWallet?.(r.wallet);
                    return { hash: r.hash };
                  },
                  "Practice mode off. This phone no longer holds a guardian key or your recovery key.",
                )
              }
            >
              {busy === "leave" && <Loader2 className="animate-spin" />} Leave
            </Button>
          </div>
        </Row>
      )}

      {session.mode === "owner" && <VersionRow account={session.account} />}

      <GuardiansSection session={session} refresh={refresh} retired={wallet.retiredGuardians} />

      <SchedulesSection session={session} snap={snap} refresh={refresh} />

      {session.mode === "owner" && <HeirSection session={session} snap={snap} refresh={refresh} wallet={wallet} />}

      <Row icon={Bot} title="Auto-execute when the wait ends" desc="The keeper calls execute() for you. It can't skip the wait, a veto or a freeze.">
        <div className="flex items-center justify-between">
          <span className="text-sm text-muted-foreground">Keeper</span>
          <KeeperSwitch account={session.account} wallet={wallet} />
        </div>
      </Row>

      <AlertsSection session={session} />

      {session.mode === "owner" && !!wallet.freezeSeed && <FreezeBotSection session={session} wallet={wallet} />}

      {session.mode === "owner" && wallet.recovered && !wallet.decoy && <RearmDuress wallet={wallet} onWallet={(w) => { onWallet?.(w); refresh(); }} />}

      {session.mode === "owner" && !!wallet.decoy && (
        <Row icon={Siren} tone="danger" title="Duress PIN" desc="Lock the app and enter your duress PIN to see what a robber sees: a real decoy wallet. Meanwhile the real one freezes silently.">
          <div className="text-xs text-muted-foreground">Decoy: {short(wallet.decoy, 6)} · instant-only, small balance</div>
          {wallet.recovered && <FreezeKeyState wallet={wallet} />}
          <DecoyActivity wallet={wallet} />
        </Row>
      )}

      <div className="pt-2">
        <Button
          variant="ghost"
          className="w-full text-muted-foreground"
          onClick={() => {
            if (confirm("Forget this practice wallet on this device? The testnet contracts stay on-chain.")) onReset();
          }}
        >
          <RotateCcw /> Reset practice mode
        </Button>
        {snap?.priceUsd && <div className="mt-2 text-center text-[11px] text-muted-foreground">XLM {usd(snap.priceUsd, 4)} from the price guard · {String(xlmFor(1, snap.priceUsd) / 10_000_000n)} XLM ≈ $1</div>}
      </div>
    </div>
  );
}

const REARM_LABEL: Record<RearmStep, string> = {
  decoy: "Creating a new decoy wallet…",
  fund: "Putting a small real balance in it…",
  propose: "Proposing this phone's freeze-only key (sign with your passkey)…",
  done: "Done",
};

/** Recovered phone: set up the decoy, freeze-only key and duress PIN again. */
function RearmDuress({ wallet, onWallet }: { wallet: Wallet; onWallet: (w: Wallet) => void }) {
  const [pin, setPin] = useState("");
  const [step, setStep] = useState<RearmStep | null>(null);
  const go = async () => {
    try {
      const w = await rearmDuress(wallet, pin, setStep);
      toast.success("Duress PIN set. The freeze-only key applies in 48h.");
      onWallet(w);
    } catch (e) {
      toast.error(friendlyError(e));
      setStep(null);
    }
  };
  return (
    <Row icon={Siren} tone="danger" title="Set up a duress PIN on this phone" desc="Your old phone held the decoy wallet and the freeze-only key. Make new ones here: a decoy with a small real balance, and a freeze-only key your guardians can veto for 48h.">
      <div data-testid="rearm-duress" className="space-y-2">
        <Input type="password" inputMode="numeric" maxLength={4} placeholder="New duress PIN (4 digits)" value={pin} onChange={(e) => setPin(e.target.value.replace(/\D/g, ""))} disabled={!!step} />
        <Button className="w-full rounded-xl" disabled={pin.length !== 4 || !!step} onClick={go}>
          {step ? <><Loader2 className="animate-spin" /> {REARM_LABEL[step]}</> : "Set up duress PIN"}
        </Button>
      </div>
    </Row>
  );
}

/** Whether the duress PIN can freeze yet (the new key waits 48h on-chain). */
function FreezeKeyState({ wallet }: { wallet: Wallet }) {
  const [active, setActive] = useState<boolean | null>(null);
  useEffect(() => {
    freezeKeyActive(wallet).then(setActive, () => setActive(null));
  }, [wallet]);
  if (active == null) return null;
  return active ? (
    <div className="mt-1 text-xs text-safe">This phone's freeze-only key is active: the duress PIN also freezes the real wallet.</div>
  ) : (
    <div data-testid="freeze-key-pending" className="mt-1 text-xs text-wait">
      This phone's freeze-only key is waiting its 48h (see "Changes waiting", then Apply). Until then the duress PIN opens the decoy but can't freeze the real wallet.
    </div>
  );
}

/** Read-only: which account code this Lifeboat runs, and what that means. No upgrade button. */
function VersionRow({ account }: { account: string }) {
  const code = usePoll(() => contractCodeHash(account), [account], 600_000);
  const current = code.data === ACCOUNT_WASM_V032;
  return (
    <Row
      icon={ShieldCheck}
      tone={code.data && !current ? "wait" : "safe"}
      title="Contract version"
      desc={
        !code.data
          ? code.error
            ? "Couldn't read the contract version right now."
            : "Reading the contract version…"
          : current
            ? "v0.3.2 (current, Dec 29): includes every protection in this app, including the Dec 29 fixes (a freeze cancels allowances; a freeze, unfreeze or recovery voids older pending changes; the daily limit holds over any exact 24 hours)."
            : "An older version (made before Dec 29). Waits, guardian veto, freeze and vault-only rescue all work, but it lacks the Dec 29 fixes: a freeze doesn't cancel allowances, older pending changes aren't voided by a freeze or recovery, and the daily limit is approximate. A new Lifeboat gets v0.3.2."
      }
    >
      {code.data && (
        <a href={contractLink(account)} target="_blank" rel="noreferrer" className="inline-flex min-h-11 items-center font-mono text-[11px] text-muted-foreground underline-offset-4 hover:underline" data-testid="contract-version">
          code {code.data.slice(0, 8)}…{code.data.slice(-6)} · check on stellar.expert
        </a>
      )}
    </Row>
  );
}
