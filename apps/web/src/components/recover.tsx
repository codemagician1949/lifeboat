/**
 * "I lost my phone": recover a Lifeboat on a new device.
 *
 *  1. Enter the Lifeboat address (it's on the Recovery Kit and in the guardian's app).
 *  2. Make a new passkey on this phone. Only its PUBLIC key leaves the device.
 *  3. Show the recovery code (text + QR) to a guardian on a call you trust.
 *     They sign `propose_recovery` with their ML-DSA key.
 *  4. Wait 7 days. Any old device can still cancel ("this isn't me").
 *  5. Finish: anyone may `apply` after the wait; then this phone is the owner.
 *
 * The pending recovery is kept in localStorage so the 7-day wait survives reloads.
 */
import { useEffect, useState } from "react";
import { motion } from "framer-motion";
import { ArrowLeft, Check, Copy, Fingerprint, Hourglass, KeyRound, Loader2, ShieldCheck } from "lucide-react";
import { QRCodeSVG } from "qrcode.react";
import { toast } from "sonner";
import { ownerListIncludes, recoveryCode, type scval } from "@lifeboat/sdk";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { InputOTP, InputOTPGroup, InputOTPSlot } from "@/components/ui/input-otp";
import { client, pinHash, saveWallet, type Wallet } from "@/lib/lifeboat";
import { createPasskey, hex, passkeySigner, passkeysAvailable, type StoredPasskey } from "@/lib/passkey";
import { countdown, short } from "@/lib/format";
import { friendlyError } from "@/lib/errors";
import type { ProposalRow } from "./proposals";

const KEY = "lifeboat.recovering.v1";
interface Pending {
  account: string;
  passkey: StoredPasskey;
  startedAt: string;
}
const load = (): Pending | null => {
  try {
    return JSON.parse(localStorage.getItem(KEY) ?? "null");
  } catch {
    return null;
  }
};
const seed = () => hex(crypto.getRandomValues(new Uint8Array(32)));
const ownerKeyOf = (p: StoredPasskey): scval.OwnerKey => ({ passkey: passkeySigner(p).publicKey });

export function RecoverFlow({ onDone, onBack }: { onDone: (w: Wallet) => void; onBack: () => void }) {
  const [pending, setPending] = useState<Pending | null>(load);
  const [account, setAccount] = useState("");
  const [busy, setBusy] = useState(false);
  const [proposal, setProposal] = useState<ProposalRow | null>(null);
  const [applied, setApplied] = useState(false);
  const [pin, setPin] = useState("");

  // Step 4: watch for the guardian's proposal and for it being applied.
  useEffect(() => {
    if (!pending) return;
    let stop = false;
    const tick = async () => {
      try {
        const c = await client(pending.account);
        const cfg = (await c.config()) as { owners: unknown[] };
        if (ownerListIncludes(cfg.owners, ownerKeyOf(pending.passkey))) return !stop && setApplied(true);
        const list = (await c.adminPending()) as unknown as ProposalRow[];
        const mine = list.find(
          (p) => p.status?.[0] === "Pending" && p.change[0] === "Recovery" && ownerListIncludes(p.change[1] as unknown[], ownerKeyOf(pending.passkey)),
        );
        if (!stop) setProposal(mine ?? null);
      } catch {
        /* keep polling */
      }
    };
    void tick();
    const t = setInterval(tick, 10_000);
    return () => {
      stop = true;
      clearInterval(t);
    };
  }, [pending]);

  const start = async () => {
    setBusy(true);
    try {
      const c = await client(account.trim());
      await c.config(); // throws if this isn't a Lifeboat
      const passkey: StoredPasskey = passkeysAvailable() ? await createPasskey("Lifeboat (recovered)") : { kind: "soft", secret: seed() };
      const p = { account: account.trim(), passkey, startedAt: new Date().toISOString() };
      localStorage.setItem(KEY, JSON.stringify(p));
      setPending(p);
    } catch (e) {
      toast.error(/not found|MissingValue|contract/i.test(String(e)) ? "That isn't a Lifeboat address on testnet." : friendlyError(e));
    } finally {
      setBusy(false);
    }
  };

  const finish = async () => {
    if (!pending || !proposal) return;
    setBusy(true);
    try {
      await (await client(pending.account)).apply(BigInt(proposal.id));
      setApplied(true);
    } catch (e) {
      toast.error(friendlyError(e));
    } finally {
      setBusy(false);
    }
  };

  const openWallet = async () => {
    if (!pending) return;
    const c = await client(pending.account);
    const cfg = (await c.config()) as { vault: string; limits: { instant_cap: bigint } };
    // This device is the owner now. It is NOT a guardian, holds no recovery
    // key and has no decoy yet: those stay with the people and paper they belong to.
    const w: Wallet = {
      v: 1,
      createdAt: new Date().toISOString(),
      account: pending.account,
      vault: cfg.vault,
      decoy: "",
      passkey: pending.passkey,
      guardianSeed: seed(),
      recoverySeed: "",
      freezeSeed: "",
      decoySeed: seed(),
      decoyGuardianSeed: seed(),
      pinHash: await pinHash(pin, pending.account),
      duressHash: "",
      instantCapUsd: Number(cfg.limits.instant_cap) / 1e7,
      txs: {},
      recovered: true,
    };
    saveWallet(w);
    localStorage.removeItem(KEY);
    onDone(w);
  };

  const code = pending ? recoveryCode({ account: pending.account, owners: [ownerKeyOf(pending.passkey)] }) : "";

  return (
    <motion.div initial={{ opacity: 0, x: 40 }} animate={{ opacity: 1, x: 0 }} className="flex flex-1 flex-col" data-testid="recover-flow">
      <button onClick={onBack} className="flex min-h-11 items-center gap-1 self-start text-sm text-muted-foreground hover:text-foreground">
        <ArrowLeft className="size-4" /> Back
      </button>
      <h1 className="mt-6 font-display text-4xl leading-tight">Recover your Lifeboat</h1>
      <p className="mt-3 text-sm text-muted-foreground">Lost your phone? Your money is still in your Lifeboat. A guardian can hand it to this phone after a 7-day wait. They can't take it, and they can't choose where it goes.</p>

      {!pending && (
        <div className="mt-8 space-y-3">
          <label className="text-xs text-muted-foreground">Your Lifeboat address (on your Recovery Kit, or ask your guardian)</label>
          <Input value={account} onChange={(e) => setAccount(e.target.value)} placeholder="C…" className="h-12 rounded-xl font-mono text-xs" />
          <Button className="h-12 w-full rounded-2xl" disabled={!/^C[A-Z2-7]{55}$/.test(account.trim()) || busy} onClick={start}>
            {busy ? <Loader2 className="animate-spin" /> : <Fingerprint />} Make a new passkey on this phone
          </Button>
        </div>
      )}

      {pending && !applied && (
        <div className="mt-6 space-y-4">
          <div className="glass rounded-3xl p-5">
            <div className="flex items-center gap-2 text-sm font-medium">
              <KeyRound className="size-4 text-safe" /> Your recovery code
            </div>
            <div className="mt-3 flex justify-center rounded-2xl bg-white p-3">
              <QRCodeSVG value={code} size={168} title="Recovery code QR code" role="img" />
            </div>
            <div className="mt-3 break-all rounded-xl bg-black/30 p-2 font-mono text-[10px] leading-relaxed text-muted-foreground" data-testid="recovery-code">
              {code}
            </div>
            <Button variant="outline" className="mt-3 w-full" onClick={() => void navigator.clipboard.writeText(code).then(() => toast.success("Copied"))}>
              <Copy /> Copy code
            </Button>
            <div className="mt-3 text-xs text-muted-foreground">Call your guardian and give them this code. In their Lifeboat app: Guardian → Help someone recover. Only your new passkey's public key is in it.</div>
          </div>
          <div className="glass flex items-center gap-3 rounded-2xl p-4 text-sm">
            {proposal ? <Hourglass className="size-5 text-wait" /> : <Loader2 className="size-5 animate-spin text-muted-foreground" />}
            <div className="min-w-0 flex-1">
              {proposal ? (
                Number(proposal.apply_after) <= Date.now() / 1000 ? (
                  <>Recovery #{String(proposal.id)} is ready.</>
                ) : (
                  <>
                    Recovery #{String(proposal.id)} signed by your guardian. This phone takes over in <b>{countdown(Number(proposal.apply_after))}</b>. If you find your old phone, you can cancel it there.
                  </>
                )
              ) : (
                <>Waiting for your guardian to sign… ({short(pending.account, 6)})</>
              )}
            </div>
          </div>
          {proposal && Number(proposal.apply_after) <= Date.now() / 1000 && (
            <Button className="h-12 w-full rounded-2xl" disabled={busy} onClick={finish}>
              {busy ? <Loader2 className="animate-spin" /> : <Check />} Finish recovery
            </Button>
          )}
          <button
            className="w-full text-xs text-muted-foreground underline-offset-4 hover:underline"
            onClick={() => {
              if (confirm("Start over? The recovery code shown here will stop working on this phone.")) {
                localStorage.removeItem(KEY);
                setPending(null);
                setProposal(null);
              }
            }}
          >
            Start over
          </button>
        </div>
      )}

      {pending && applied && (
        <div className="mt-8 space-y-4">
          <div className="glass flex items-center gap-3 rounded-2xl p-4">
            <ShieldCheck className="size-6 text-safe" />
            <div className="text-sm">This phone is now the owner of {short(pending.account, 6)}. Choose a PIN to open it.</div>
          </div>
          <InputOTP maxLength={4} value={pin} onChange={setPin}>
            <InputOTPGroup>
              {[0, 1, 2, 3].map((k) => (
                <InputOTPSlot key={k} index={k} />
              ))}
            </InputOTPGroup>
          </InputOTP>
          <Button className="h-12 w-full rounded-2xl" disabled={pin.length !== 4} onClick={openWallet}>
            Open my Lifeboat
          </Button>
          <div className="text-xs text-muted-foreground">Your guardians, vault, limits and heir are unchanged. A recovered phone has no duress PIN or decoy wallet; setting those up again isn't built yet.</div>
        </div>
      )}
    </motion.div>
  );
}
