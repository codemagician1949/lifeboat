/**
 * Guardian mode on the guardian's own phone:
 *   /join?account=C…      accept an invite: make the ML-DSA-65 key here, encrypt it, back it up
 *   /guardian?account=C…  the inbox: alerts with the Copilot's explanation, Veto / Freeze / Rescue / Release
 */
import { useEffect, useMemo, useState } from "react";
import { useSearchParams } from "react-router-dom";
import { AnimatePresence, motion } from "framer-motion";
import { Check, Copy, Download, Fingerprint, KeyRound, Loader2, Lock, ShieldCheck, Upload } from "lucide-react";
import { QRCodeSVG } from "qrcode.react";
import { toast } from "sonner";
import type { GuardianKey } from "@lifeboat/sdk";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Logo } from "@/components/brand";
import { client, snapshot, usePoll, type HistoryEvent, type Session } from "@/lib/lifeboat";
import { backupFile, createGuardian, loadGuardian, prfLikely, restoreBackup, saveGuardian, unlockGuardian, type GuardianVault } from "@/lib/guardian-store";
import { hex } from "@/lib/passkey";
import { short } from "@/lib/format";
import { useHistory } from "./Wallet";
import Guardian from "./Guardian";
import { AlertsSection } from "./Protection";

const isAccount = (a: string | null): a is string => !!a && /^C[A-Z2-7]{55}$/.test(a);

function Shell({ children, sub }: { children: React.ReactNode; sub?: string }) {
  return (
    <div className="ocean-bg grain min-h-screen">
      <div className="mx-auto max-w-md px-5 pb-16 pt-6">
        <header className="mb-6 flex items-center gap-2">
          <Logo className="size-7" />
          <div>
            <div className="text-sm font-medium leading-tight">Lifeboat · Guardian</div>
            <div className="text-[11px] text-muted-foreground">{sub ?? "Testnet"}</div>
          </div>
        </header>
        {children}
      </div>
    </div>
  );
}

function download(v: GuardianVault) {
  const a = document.createElement("a");
  a.href = URL.createObjectURL(backupFile(v));
  a.download = `lifeboat-guardian-${v.keyHash.slice(0, 8)}.json`;
  a.click();
  URL.revokeObjectURL(a.href);
}

export function GuardianJoin() {
  const [params] = useSearchParams();
  const account = params.get("account");
  const [vault, setVault] = useState<GuardianVault | null>(() => loadGuardian());
  const [pass, setPass] = useState("");
  const [busy, setBusy] = useState(false);
  const [prf, setPrf] = useState<boolean | null>(null);
  const [backedUp, setBackedUp] = useState(false);
  useEffect(() => void prfLikely().then(setPrf), []);

  useEffect(() => {
    if (vault && isAccount(account) && !vault.accounts.includes(account)) {
      const v = { ...vault, accounts: [...vault.accounts, account] };
      saveGuardian(v);
      setVault(v);
    }
  }, [vault, account]);

  if (!isAccount(account) && !vault) {
    return (
      <Shell>
        <div className="glass rounded-3xl p-6 text-sm text-muted-foreground">This invite link is incomplete. Ask the owner to send it again from Rules → Guardians → Invite.</div>
      </Shell>
    );
  }

  const create = async (preferPrf: boolean) => {
    setBusy(true);
    try {
      const r = await createGuardian({ account: account!, passphrase: pass || undefined, preferPrf });
      setVault(r.vault);
      toast.success(r.vault.kind === "prf" ? "Key made and locked to your passkey." : "Key made and locked with your passphrase.");
    } catch (e) {
      const m = (e as Error).message;
      toast.error(m === "no-prf" ? "This device's passkeys can't encrypt. Use a passphrase instead." : m === "cancelled" ? "Cancelled." : m);
      if (m === "no-prf") setPrf(false);
    } finally {
      setBusy(false);
    }
  };

  return (
    <Shell sub={account ? `Invited to guard ${short(account, 5)}` : undefined}>
      <AnimatePresence mode="wait">
        {!vault ? (
          <motion.div key="make" initial={{ opacity: 0, y: 8 }} animate={{ opacity: 1, y: 0 }} className="space-y-4">
            <h1 className="font-display text-4xl leading-tight">You've been asked to be a guardian</h1>
            <p className="text-sm text-muted-foreground">
              You'll be told about every big transfer and rule change. You can <b className="text-foreground">veto</b>, <b className="text-foreground">freeze</b>, or <b className="text-foreground">rescue</b> the money to the owner's own vault.
              You can never send it anywhere else, so even you can't be forced to steal it.
            </p>
            <div className="glass space-y-3 rounded-3xl p-5">
              <div className="flex items-center gap-2 text-sm font-medium">
                <KeyRound className="size-4 text-safe" /> Your guardian key (ML-DSA-65)
              </div>
              <p className="text-xs text-muted-foreground">Made on this phone and never sent anywhere. It's locked with your fingerprint or face (passkey) where supported, or with a passphrase.</p>
              {prf !== false && (
                <Button className="h-12 w-full rounded-2xl" disabled={busy} onClick={() => create(true)}>
                  {busy ? <Loader2 className="animate-spin" /> : <Fingerprint />} Make my key (passkey)
                </Button>
              )}
              <div className="flex gap-2">
                <Input type="password" value={pass} onChange={(e) => setPass(e.target.value)} placeholder={prf === false ? "Passphrase (8+ characters)" : "…or a passphrase"} className="h-11 rounded-xl" />
                <Button variant="secondary" className="h-11 shrink-0 rounded-xl" disabled={busy || pass.length < 8} onClick={() => create(false)}>
                  <Lock /> Use
                </Button>
              </div>
              <label className="flex cursor-pointer items-center justify-center gap-2 pt-1 text-xs text-muted-foreground hover:text-foreground">
                <Upload className="size-3.5" /> Restore from a backup file
                <input
                  type="file"
                  accept="application/json"
                  className="hidden"
                  onChange={async (e) => {
                    const f = e.target.files?.[0];
                    if (!f) return;
                    try {
                      setVault(await restoreBackup(f));
                      toast.success("Backup restored.");
                    } catch (err) {
                      toast.error((err as Error).message);
                    }
                  }}
                />
              </label>
            </div>
          </motion.div>
        ) : (
          <motion.div key="done" initial={{ opacity: 0, y: 8 }} animate={{ opacity: 1, y: 0 }} className="space-y-4">
            <h1 className="font-display text-4xl leading-tight">Send this to the owner</h1>
            <p className="text-sm text-muted-foreground">They paste or scan it in Rules → Guardians. You become a guardian 48 hours later (their other guardians can veto it).</p>
            <div className="glass flex flex-col items-center gap-4 rounded-3xl p-5">
              <div className="rounded-2xl bg-white p-3">
                <QRCodeSVG value={vault.keyHash} size={170} title="Guardian key QR code" role="img" />
              </div>
              <div className="break-all text-center font-mono text-xs">{vault.keyHash}</div>
              <Button
                variant="outline"
                className="h-11 w-full rounded-2xl"
                onClick={() => {
                  void navigator.clipboard.writeText(vault.keyHash);
                  toast.success("Fingerprint copied");
                }}
              >
                <Copy /> Copy key fingerprint
              </Button>
            </div>
            <div className="glass rounded-3xl p-5">
              <div className="text-sm font-medium">Back up your key</div>
              <p className="mt-1 text-xs text-muted-foreground">
                The file is encrypted ({vault.kind === "prf" ? "it opens only with this passkey" : "it opens only with your passphrase"}). Keep it somewhere safe, like your cloud drive or email.
              </p>
              <Button
                variant="secondary"
                className="mt-3 h-11 w-full rounded-2xl"
                onClick={() => {
                  download(vault);
                  setBackedUp(true);
                }}
              >
                {backedUp ? <Check /> : <Download />} {backedUp ? "Downloaded" : "Download backup"}
              </Button>
            </div>
            <Button className="h-12 w-full rounded-2xl" onClick={() => (window.location.href = `/guardian?account=${account ?? vault.accounts[0]}`)}>
              <ShieldCheck /> Open my guardian inbox
            </Button>
          </motion.div>
        )}
      </AnimatePresence>
    </Shell>
  );
}

function Inbox({ account, g }: { account: string; g: GuardianKey }) {
  const snap = usePoll(() => snapshot(account), [account], 6000);
  const hist = useHistory(account);
  const cfg = usePoll(async () => (await client(account)).config() as Promise<{ guardians: Uint8Array[] }>, [account], 20000);
  const active = cfg.data ? cfg.data.guardians.some((x) => hex(new Uint8Array(x as ArrayLike<number>)) === hex(g.keyHash)) : null;
  const session = useMemo<Session>(
    () => ({ mode: "owner", account, vault: "", owner: { index: 0, ed25519: { publicKey: new Uint8Array(32), sign: () => { throw new Error("guardians never sign as the owner"); } } } as never, guardian: g, instantCapUsd: 0 }),
    [account, g],
  );
  const refresh = () => {
    void snap.refresh();
    void hist.refresh();
  };
  return (
    <div className="space-y-5">
      {active === false && (
        <div className="rounded-2xl bg-wait/10 p-4 text-sm ring-1 ring-wait/30">
          <div className="font-medium text-wait">Not active yet</div>
          <div className="text-muted-foreground">The owner has to add your key fingerprint; it becomes active 48h later. You'll see their alerts here from then on.</div>
        </div>
      )}
      <Guardian session={session} snap={snap.data} hist={(hist.data ?? []) as HistoryEvent[]} refresh={refresh} standalone />
      <AlertsSection session={session} role="guardian" />
    </div>
  );
}

export function GuardianHome() {
  const [params, setParams] = useSearchParams();
  const vault = loadGuardian();
  const [g, setG] = useState<GuardianKey | null>(null);
  const [pass, setPass] = useState("");
  const [busy, setBusy] = useState(false);
  const accounts = vault?.accounts ?? [];
  const account = isAccount(params.get("account")) && accounts.includes(params.get("account")!) ? params.get("account")! : accounts[0];

  if (!vault || !account) {
    return (
      <Shell>
        <div className="glass rounded-3xl p-6 text-sm text-muted-foreground">There's no guardian key on this device yet. Open the invite link the owner sent you.</div>
      </Shell>
    );
  }

  const unlock = async () => {
    setBusy(true);
    try {
      setG(await unlockGuardian(vault, pass));
    } catch (e) {
      toast.error((e as Error).message === "cancelled" ? "Cancelled." : (e as Error).message);
    } finally {
      setBusy(false);
    }
  };

  return (
    <Shell sub={`Guarding ${short(account, 5)}`}>
      {accounts.length > 1 && (
        <div className="mb-4 flex gap-2 overflow-x-auto">
          {accounts.map((a) => (
            <button key={a} onClick={() => setParams({ account: a })} className={a === account ? "rounded-full bg-safe/15 px-3 py-1 text-xs text-safe ring-1 ring-safe/40" : "rounded-full px-3 py-1 text-xs ring-1 ring-white/15"}>
              {short(a, 4)}
            </button>
          ))}
        </div>
      )}
      {!g ? (
        <div className="glass flex flex-col items-center gap-4 rounded-3xl p-8 text-center">
          <Lock className="size-10 text-safe" />
          <div className="font-display text-3xl">Unlock your guardian key</div>
          <div className="text-sm text-muted-foreground">Key {vault.keyHash.slice(0, 12)}… · {vault.kind === "prf" ? "locked to your passkey" : "locked with your passphrase"}</div>
          {vault.kind === "passphrase" && <Input type="password" value={pass} onChange={(e) => setPass(e.target.value)} placeholder="Passphrase" className="h-11 rounded-xl" onKeyDown={(e) => e.key === "Enter" && unlock()} />}
          <Button className="h-12 w-full rounded-2xl" disabled={busy || (vault.kind === "passphrase" && !pass)} onClick={unlock}>
            {busy ? <Loader2 className="animate-spin" /> : <Fingerprint />} Unlock
          </Button>
          <button className="text-xs text-muted-foreground hover:text-foreground" onClick={() => download(vault)}>
            Download encrypted backup
          </button>
        </div>
      ) : (
        <Inbox account={account} g={g} />
      )}
    </Shell>
  );
}
