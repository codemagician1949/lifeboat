/**
 * Rule changes waiting in the admin queue, in plain words.
 *
 * - Owner: every pending change with a countdown, Cancel (owner only) and
 *   Apply once the wait is over. A guardian-started recovery gets a red
 *   banner: if you still have your phone, it isn't you, so cancel it.
 * - Guardian: "Help recover" turns the owner's recovery code (from their new
 *   phone) into a signed `propose_recovery`. The keys come from the owner's
 *   new device; the guardian only vouches for them.
 */
import { useState } from "react";
import { motion } from "framer-motion";
import { AlertTriangle, Ban, Check, KeyRound, Loader2, ShieldAlert, Smartphone } from "lucide-react";
import { toast } from "sonner";
import { parseRecoveryCode } from "@lifeboat/sdk";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { client, usePoll, type Session } from "@/lib/lifeboat";
import { countdown, explorer, short, usd7 } from "@/lib/format";
import { friendlyError } from "@/lib/errors";
import { cn } from "@/lib/utils";

export interface ProposalRow {
  id: bigint | number | string;
  change: unknown[];
  proposer: unknown[];
  created_at: bigint | number;
  apply_after: bigint | number;
  status: unknown[];
  /** v0.3.2+: voided by a later freeze, unfreeze or recovery. */
  stale?: boolean;
}

const hexOf = (v: unknown) => Array.from(v instanceof Uint8Array ? v : new Uint8Array(v as ArrayLike<number>), (x) => x.toString(16).padStart(2, "0")).join("");

/** Plain-language title and detail for an AdminChange as decoded from the chain. */
export function describeChange(change: unknown[]): { title: string; detail: string; danger: boolean } {
  const [tag, a, b, c] = change as [string, unknown, unknown, unknown];
  switch (tag) {
    case "SetLimits": {
      const l = a as Record<string, bigint>;
      return { title: "Raise or change limits", detail: `instant cap ${usd7(l.instant_cap)?.toFixed(0) ?? "?"} USD, contacts ${usd7(l.contact_cap)?.toFixed(0) ?? "?"} USD`, danger: false };
    }
    case "AddContact":
      return { title: "Add a trusted contact", detail: short(String(a), 6), danger: false };
    case "AddGuardian":
      return { title: "Add a guardian", detail: `key ${hexOf(a).slice(0, 12)}…`, danger: false };
    case "RemoveGuardian":
      return { title: "Remove a guardian", detail: `key ${hexOf(a).slice(0, 12)}… · that guardian can't veto this`, danger: false };
    case "SetVault":
      return { title: "Change the vault", detail: `rescues would go to ${short(String(a), 6)}`, danger: true };
    case "SetHeir":
      return { title: "Change the heir", detail: a ? short(String(a), 6) : "remove the heir", danger: true };
    case "SetAllowed":
      return { title: c ? "Allow a contract call" : "Remove an allowed call", detail: `${short(String(a), 6)} · ${String(b)}`, danger: Boolean(c) };
    case "SetPriceGuard":
      return { title: "Change the price source", detail: short(String(a), 6), danger: true };
    case "SetFreezeKey":
      return { title: "Change the freeze-only key", detail: a ? `${hexOf(a).slice(0, 12)}…` : "remove it", danger: false };
    case "AddSchedule":
      return { title: "New scheduled payment", detail: short(String((a as { to?: string })?.to ?? ""), 6), danger: false };
    case "Upgrade":
      return { title: "Upgrade the contract code", detail: `Wasm ${hexOf(a).slice(0, 12)}… · also needs a guardian's ML-DSA approval`, danger: true };
    case "Recovery":
      return { title: "Recovery: new owner keys", detail: `${(a as unknown[]).length} new key(s) would replace every current owner key`, danger: true };
    case "Unfreeze":
      return { title: "Unfreeze without a guardian", detail: "the owner alone, after 72h", danger: false };
    default:
      return { title: String(tag), detail: "", danger: false };
  }
}

const isPending = (p: ProposalRow) => p.status?.[0] === "Pending";
const byGuardian = (p: ProposalRow) => p.proposer?.[0] === "Guardian";
const ready = (p: ProposalRow) => Number(p.apply_after) <= Date.now() / 1000;

/** Owner: what's waiting to change, with Cancel and (when due) Apply. */
export function OwnerProposals({ session, refresh }: { session: Session; refresh: () => void }) {
  const q = usePoll(
    async () => {
      const c = await client(session.account);
      const rows = (await c.adminPending()) as unknown as ProposalRow[];
      // v0.3.2+: a freeze, unfreeze or recovery voids older proposals. (Older
      // accounts have no is_stale view: treat everything as live.)
      return Promise.all(rows.map(async (p) => ({ ...p, stale: p.status?.[0] === "Pending" ? await c.isStale(BigInt(p.id)).catch(() => false) : false })));
    },
    [session.account],
    9000,
  );
  const [busy, setBusy] = useState<string | null>(null);
  const items = (q.data ?? []).filter(isPending);
  if (!items.length) return null;
  const recovery = items.find((p) => p.change[0] === "Recovery" && !p.stale);

  const act = async (key: string, fn: () => Promise<{ hash: string }>, ok: string) => {
    setBusy(key);
    try {
      const r = await fn();
      toast.success(ok, { action: { label: "Explorer", onClick: () => window.open(explorer(r.hash)) } });
      void q.refresh();
      refresh();
    } catch (e) {
      toast.error(friendlyError(e));
    } finally {
      setBusy(null);
    }
  };

  return (
    <motion.section initial={{ opacity: 0, y: 8 }} animate={{ opacity: 1, y: 0 }} className="glass rounded-3xl p-5" data-testid="owner-proposals">
      <div className="flex items-center gap-2 font-medium">
        <ShieldAlert className="size-5 text-wait" /> Changes waiting
      </div>
      <div className="mt-0.5 text-sm text-muted-foreground">Nothing here applies before its countdown ends, and you can cancel any of it.</div>
      {recovery && byGuardian(recovery) && (
        <div className="mt-4 flex gap-3 rounded-2xl bg-danger/10 p-3 text-sm ring-1 ring-danger/30">
          <AlertTriangle className="mt-0.5 size-5 shrink-0 text-danger" />
          <div>
            <div className="font-medium text-danger">A guardian started a recovery of this account</div>
            <div className="mt-0.5 text-muted-foreground">It hands your Lifeboat to new keys in {countdown(Number(recovery.apply_after))}. If you still have this phone, you didn't lose it: cancel now. Guardians can't stop a recovery; only you can.</div>
          </div>
        </div>
      )}
      <div className="mt-4 space-y-2">
        {items.map((p) => {
          const d = describeChange(p.change);
          const id = BigInt(p.id);
          return (
            <div key={String(p.id)} data-stale={p.stale ? "1" : undefined} className={cn("flex items-center justify-between gap-3 rounded-2xl bg-black/20 p-3", d.danger && "ring-1 ring-danger/30")}>
              <div className="min-w-0">
                <div className="truncate text-sm font-medium">
                  #{String(p.id)} · {d.title}
                </div>
                <div className="truncate text-[11px] text-muted-foreground">
                  {d.detail} · by {byGuardian(p) ? "a guardian" : "you"} ·{" "}
                  {p.stale ? <span className="text-wait">void: made before a freeze, unfreeze or recovery</span> : ready(p) ? "ready to apply" : `applies in ${countdown(Number(p.apply_after))}`}
                </div>
              </div>
              <div className="flex shrink-0 gap-1.5">
                {p.stale && (
                  <Button size="sm" variant="outline" disabled={!!busy} onClick={() => act(`d${id}`, async () => (await client(session.account)).dropStale(id), `Void change #${id} cleared.`)}>
                    {busy === `d${id}` ? <Loader2 className="animate-spin" /> : <Check />} Clear
                  </Button>
                )}
                {!p.stale && ready(p) && p.change[0] !== "Upgrade" && (
                  <Button size="sm" variant="outline" disabled={!!busy} onClick={() => act(`a${id}`, async () => (await client(session.account)).apply(id), `Change #${id} applied.`)}>
                    {busy === `a${id}` ? <Loader2 className="animate-spin" /> : <Check />} Apply
                  </Button>
                )}
                <Button size="sm" variant={d.danger ? "destructive" : "ghost"} disabled={!!busy} onClick={() => act(`c${id}`, async () => (await client(session.account)).cancelProposal(session.owner, id), `Change #${id} cancelled.`)}>
                  {busy === `c${id}` ? <Loader2 className="animate-spin" /> : <Ban />} Cancel
                </Button>
              </div>
            </div>
          );
        })}
      </div>
    </motion.section>
  );
}

/** Guardian: turn the owner's recovery code into a signed recovery proposal. */
export function HelpRecover({ session }: { session: Session }) {
  const [code, setCode] = useState("");
  const [busy, setBusy] = useState(false);
  let parsed: ReturnType<typeof parseRecoveryCode> | null = null;
  let err = "";
  try {
    if (code.trim()) parsed = parseRecoveryCode(code);
  } catch (e) {
    err = (e as Error).message;
  }
  const submit = async () => {
    if (!parsed) return;
    setBusy(true);
    try {
      const r = await (await client(parsed.account)).proposeRecovery(session.guardian, parsed.owners);
      toast.success(`Recovery proposed (#${String(r.returnValue)}). It applies in 7 days unless the owner cancels.`, {
        action: { label: "Explorer", onClick: () => window.open(explorer(r.hash)) },
      });
      setCode("");
    } catch (e) {
      toast.error(friendlyError(e));
    } finally {
      setBusy(false);
    }
  };
  return (
    <section className="glass rounded-3xl p-5">
      <div className="flex items-center gap-2 font-medium">
        <KeyRound className="size-5 text-safe" /> Help someone recover
      </div>
      <p className="mt-1 text-sm text-muted-foreground">
        Lost phone? On their new phone they tap <em>Recover my Lifeboat</em> and get a recovery code. Paste it here. Their new keys take over after 7 days, and only they can cancel it. Money doesn't move, and it can't come to you.
      </p>
      <Input className="mt-3 font-mono text-xs" placeholder="lifeboat-recover:C…" value={code} onChange={(e) => setCode(e.target.value)} />
      {err && <div className="mt-2 text-xs text-danger">{err}</div>}
      {parsed && (
        <div className="mt-3 flex gap-3 rounded-2xl bg-wait/10 p-3 text-xs ring-1 ring-wait/30">
          <Smartphone className="size-4 shrink-0 text-wait" />
          <div>
            Account {short(parsed.account, 6)} · {parsed.owners.length} new {parsed.owners.length === 1 ? "key" : "keys"} ({parsed.owners.map((o) => ("passkey" in o ? "passkey" : "device key")).join(", ")}).
            <div className="mt-1 text-muted-foreground">Only continue if they gave you this code themselves, on a call you trust. Someone rushing you is the warning sign.</div>
          </div>
        </div>
      )}
      <Button className="mt-3 w-full" disabled={!parsed || busy} onClick={submit}>
        {busy && <Loader2 className="animate-spin" />} Sign recovery with my guardian key
      </Button>
    </section>
  );
}
