import { useMemo, useState } from "react";
import { AnimatePresence, motion } from "framer-motion";
import { ArrowLeft, ArrowRight, Check, ExternalLink, Fingerprint, KeyRound, Loader2, ShieldCheck, Siren, Users, Vault } from "lucide-react";
import { QRCodeSVG } from "qrcode.react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { InputOTP, InputOTPGroup, InputOTPSlot } from "@/components/ui/input-otp";
import { Logo, Waves } from "@/components/brand";
import { createLifeboat, type Step, type Wallet } from "@/lib/lifeboat";
import { passkeysAvailable } from "@/lib/passkey";
import { explorer, short } from "@/lib/format";
import { cn } from "@/lib/utils";
import { RecoverFlow } from "@/components/recover";

const caps = [10, 25, 50];

const steps: { key: Step; label: string }[] = [
  { key: "passkey", label: "Creating your passkey" },
  { key: "keys", label: "Generating guardian and recovery keys (ML-DSA-65)" },
  { key: "vault", label: "Deploying your two-key vault" },
  { key: "sign", label: "Signing your rules with your passkey" },
  { key: "deploy", label: "Factory deploys your Lifeboat" },
  { key: "link", label: "Linking your vault to your Lifeboat's clock" },
  { key: "decoy", label: "Creating your decoy wallet" },
  { key: "fund", label: "Adding practice money (testnet)" },
];

function Shell({ children, step, total, onBack }: { children: React.ReactNode; step: number; total: number; onBack?: () => void }) {
  return (
    <div className="ocean-bg grain relative flex min-h-screen flex-col overflow-hidden">
      <div className="mx-auto flex w-full max-w-md items-center justify-between px-5 pt-6">
        {onBack ? (
          <Button variant="ghost" size="icon" onClick={onBack} aria-label="Back">
            <ArrowLeft />
          </Button>
        ) : (
          <Logo className="size-8" />
        )}
        <div className="flex gap-1.5">
          {Array.from({ length: total }).map((_, i) => (
            <span key={i} className={cn("h-1.5 rounded-full transition-all", i <= step ? "w-6 bg-safe" : "w-2 bg-white/15")} />
          ))}
        </div>
        <span className="rounded-full bg-wait/10 px-2.5 py-1 text-[11px] text-wait ring-1 ring-wait/30">Testnet practice</span>
      </div>
      <div className="mx-auto flex w-full max-w-md flex-1 flex-col px-5 pb-10 pt-8">{children}</div>
      <Waves className="opacity-60" />
    </div>
  );
}

const slide = {
  initial: { opacity: 0, x: 40 },
  animate: { opacity: 1, x: 0 },
  exit: { opacity: 0, x: -40 },
  transition: { type: "spring" as const, stiffness: 260, damping: 30 },
};

export default function Onboard({ onDone }: { onDone: (w: Wallet) => void }) {
  const [i, setI] = useState(0);
  const [name, setName] = useState("Mum");
  const [cap, setCap] = useState(10);
  const [pin, setPin] = useState("");
  const [duress, setDuress] = useState("");
  const [checks, setChecks] = useState([false, false, false]);
  const [progress, setProgress] = useState<Step | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [wallet, setWallet] = useState<Wallet | null>(null);
  const hasPasskeys = useMemo(passkeysAvailable, []);

  const go = async () => {
    setError(null);
    setI(4);
    try {
      const w = await createLifeboat({ name, instantCapUsd: cap, pin, duressPin: duress }, (s) => setProgress(s));
      setWallet(w);
      setI(5);
    } catch (e) {
      setError((e as Error).message);
    }
  };

  const at = progress ? steps.findIndex((s) => s.key === progress) : -1;
  const [recovering, setRecovering] = useState(() => !!localStorage.getItem("lifeboat.recovering.v1"));
  if (recovering)
    return (
      <Shell step={0} total={1}>
        <RecoverFlow onDone={onDone} onBack={() => setRecovering(false)} />
      </Shell>
    );

  return (
    <Shell step={i} total={7} onBack={i > 0 && i < 4 ? () => setI(i - 1) : undefined}>
      <AnimatePresence mode="wait">
        {i === 0 && (
          <motion.div key="0" {...slide} className="flex flex-1 flex-col">
            <motion.div initial={{ scale: 0.8, opacity: 0 }} animate={{ scale: 1, opacity: 1 }} transition={{ delay: 0.1 }}>
              <Logo className="size-16" animate />
            </motion.div>
            <h1 className="mt-8 font-display text-5xl leading-tight">Let's set up your Lifeboat.</h1>
            <p className="mt-4 text-muted-foreground">
              In two minutes you'll have a real smart wallet on Stellar testnet, with practice money. You'll play two people: the owner, and the guardian who protects them.
            </p>
            <div className="mt-8 space-y-3">
              {[
                { icon: Fingerprint, t: "Your face or fingerprint signs", d: "A passkey. No seed phrase." },
                { icon: Users, t: "A guardian watches big transfers", d: "They can veto, freeze or rescue. Never redirect." },
                { icon: Siren, t: "A duress PIN opens a decoy", d: "And silently freezes the real wallet." },
              ].map((x) => (
                <div key={x.t} className="glass flex items-center gap-4 rounded-2xl p-4">
                  <x.icon className="size-5 text-safe" />
                  <div>
                    <div className="text-sm font-medium">{x.t}</div>
                    <div className="text-xs text-muted-foreground">{x.d}</div>
                  </div>
                </div>
              ))}
            </div>
            <div className="mt-auto pt-8">
              <label htmlFor="owner-name" className="text-xs text-muted-foreground">What should we call the owner?</label>
              <Input id="owner-name" value={name} onChange={(e) => setName(e.target.value)} className="mt-2 h-12 rounded-xl text-base" />
              <Button className="mt-4 h-12 w-full rounded-2xl text-base" onClick={() => setI(1)} disabled={!name.trim()}>
                Begin <ArrowRight data-icon="inline-end" />
              </Button>
              <button className="mt-1 min-h-11 w-full text-center text-sm text-muted-foreground underline-offset-4 hover:text-foreground hover:underline" onClick={() => setRecovering(true)}>
                Lost your phone? Recover your Lifeboat
              </button>
            </div>
          </motion.div>
        )}

        {i === 1 && (
          <motion.div key="1" {...slide} className="flex flex-1 flex-col">
            <div className="text-sm uppercase tracking-[0.2em] text-safe">Step 1 · Your limit</div>
            <h1 className="mt-3 font-display text-4xl">How much can go out instantly each day?</h1>
            <p className="mt-3 text-muted-foreground">Anything above this waits 24 to 72 hours, depending on the amount, and your guardian is told. For practice we keep it small.</p>
            <div className="mt-8 grid grid-cols-3 gap-3">
              {caps.map((c) => (
                <button
                  key={c}
                  onClick={() => setCap(c)}
                  className={cn(
                    "rounded-2xl p-5 text-left ring-1 transition-all",
                    cap === c ? "bg-safe/15 ring-safe shadow-[0_10px_40px_-15px_oklch(0.84_0.13_188)]" : "glass ring-transparent hover:ring-white/20",
                  )}
                >
                  <div className="font-display text-3xl">${c}</div>
                  <div className="text-xs text-muted-foreground">per 24h</div>
                </button>
              ))}
            </div>
            <div className="glass mt-6 space-y-2 rounded-2xl p-4 text-sm">
              <div className="flex justify-between"><span className="text-muted-foreground">Up to ${cap}</span><span className="text-safe">Instant</span></div>
              <div className="flex justify-between"><span className="text-muted-foreground">${cap} – $1,000</span><span className="text-wait">Waits 24h</span></div>
              <div className="flex justify-between"><span className="text-muted-foreground">$1,000 – $10,000</span><span className="text-wait">Waits 48h</span></div>
              <div className="flex justify-between"><span className="text-muted-foreground">Over $10,000 or unknown tokens</span><span className="text-wait">Waits 72h</span></div>
            </div>
            <Button className="mt-auto h-12 w-full rounded-2xl text-base" onClick={() => setI(2)}>
              Continue <ArrowRight data-icon="inline-end" />
            </Button>
          </motion.div>
        )}

        {i === 2 && (
          <motion.div key="2" {...slide} className="flex flex-1 flex-col">
            <div className="text-sm uppercase tracking-[0.2em] text-safe">Step 2 · Your PINs</div>
            <h1 className="mt-3 font-display text-4xl">Two PINs. One opens a decoy.</h1>
            <p className="mt-3 text-muted-foreground">Your everyday PIN opens your wallet. If someone forces you, enter the duress PIN instead.</p>
            <div className="mt-8 space-y-6">
              <div>
                <div className="mb-2 text-sm">Everyday PIN</div>
                <InputOTP aria-label="Everyday PIN" maxLength={4} value={pin} onChange={setPin}>
                  <InputOTPGroup className="gap-3">
                    {[0, 1, 2, 3].map((k) => <InputOTPSlot key={k} index={k} className="size-14 rounded-xl border text-2xl" />)}
                  </InputOTPGroup>
                </InputOTP>
              </div>
              <div>
                <div className="mb-2 flex items-center gap-2 text-sm"><Siren className="size-4 text-danger" /> Duress PIN</div>
                <InputOTP aria-label="Duress PIN" maxLength={4} value={duress} onChange={setDuress}>
                  <InputOTPGroup className="gap-3">
                    {[0, 1, 2, 3].map((k) => <InputOTPSlot key={k} index={k} className="size-14 rounded-xl border text-2xl" />)}
                  </InputOTPGroup>
                </InputOTP>
                {pin.length === 4 && duress.length === 4 && pin === duress && <div className="mt-2 text-sm text-danger">The two PINs must be different.</div>}
              </div>
            </div>
            <p className="mt-6 text-xs text-muted-foreground">Duress mode protects money, not people. Hand over the decoy. Don't resist.</p>
            <Button className="mt-auto h-12 w-full rounded-2xl text-base" disabled={pin.length !== 4 || duress.length !== 4 || pin === duress} onClick={() => setI(3)}>
              Continue <ArrowRight data-icon="inline-end" />
            </Button>
          </motion.div>
        )}

        {i === 3 && (
          <motion.div key="3" {...slide} className="flex flex-1 flex-col">
            <div className="text-sm uppercase tracking-[0.2em] text-safe">Step 3 · Ready</div>
            <h1 className="mt-3 font-display text-4xl">Here's what we'll create.</h1>
            <div className="mt-6 space-y-3">
              {[
                { icon: Fingerprint, t: hasPasskeys ? "A passkey on this device" : "A demo key (this browser has no passkeys)", d: hasPasskeys ? "You'll be asked for Face ID / fingerprint twice." : "Practice only. Real use needs a passkey." },
                { icon: ShieldCheck, t: "A guardian key (ML-DSA-65)", d: "In real life it lives on your guardian's phone. Here, you'll play the guardian too." },
                { icon: Vault, t: "Your own vault", d: "Opens only with your passkey plus an offline recovery key." },
                { icon: Siren, t: "A decoy wallet", d: "Real, small balance. Nothing links it to the real one on screen." },
              ].map((x) => (
                <div key={x.t} className="glass flex gap-4 rounded-2xl p-4">
                  <x.icon className="mt-0.5 size-5 shrink-0 text-safe" />
                  <div>
                    <div className="text-sm font-medium">{x.t}</div>
                    <div className="text-xs text-muted-foreground">{x.d}</div>
                  </div>
                </div>
              ))}
            </div>
            <Button className="mt-auto h-12 w-full rounded-2xl text-base" onClick={go}>
              <Fingerprint data-icon="inline-start" /> Create my Lifeboat
            </Button>
          </motion.div>
        )}

        {i === 4 && (
          <motion.div key="4" {...slide} className="flex flex-1 flex-col">
            <h1 className="font-display text-4xl">Building your Lifeboat…</h1>
            <p className="mt-2 text-sm text-muted-foreground">Real transactions on Stellar testnet, fees paid by the relayer.</p>
            <div className="mt-8 space-y-2">
              {steps.map((s, k) => {
                const state = error && k === at ? "error" : k < at || progress === "done" ? "done" : k === at ? "active" : "todo";
                return (
                  <motion.div
                    key={s.key}
                    initial={{ opacity: 0, y: 8 }}
                    animate={{ opacity: state === "todo" ? 0.4 : 1, y: 0 }}
                    transition={{ delay: k * 0.04 }}
                    className={cn("flex items-center gap-3 rounded-xl px-3 py-3", state === "active" && "glass")}
                  >
                    <span
                      className={cn(
                        "grid size-7 place-items-center rounded-full ring-1",
                        state === "done" ? "bg-safe text-primary-foreground ring-safe" : state === "active" ? "text-safe ring-safe/50" : state === "error" ? "text-danger ring-danger" : "ring-white/15",
                      )}
                    >
                      {state === "done" ? <Check className="size-4" /> : state === "active" ? <Loader2 className="size-4 animate-spin" /> : null}
                    </span>
                    <span className="text-sm">{s.label}</span>
                  </motion.div>
                );
              })}
            </div>
            {error && (
              <div data-testid="onboard-error" className="mt-6 rounded-2xl bg-danger/10 p-4 text-sm text-danger ring-1 ring-danger/30">
                <span>{error}</span>
                <Button variant="outline" className="mt-3 w-full" onClick={go}>
                  Try again
                </Button>
              </div>
            )}
          </motion.div>
        )}

        {i === 5 && wallet && (
          <motion.div key="5" {...slide} className="flex flex-1 flex-col">
            <div className="text-sm uppercase tracking-[0.2em] text-wait">Recovery Kit</div>
            <h1 className="mt-3 font-display text-4xl">Your vault's offline key.</h1>
            <p className="mt-3 text-sm text-muted-foreground">
              Your vault opens only with this key <em>plus</em> your passkey. In real use, print it and keep it away from your phone. In practice mode we also keep a copy on this device.
            </p>
            <div className="glass mt-6 flex items-center gap-5 rounded-3xl p-5">
              <div className="rounded-xl bg-white p-2">
                <QRCodeSVG value={`lifeboat-recovery:${wallet.vault}:${wallet.recoverySeed}`} size={112} title="Recovery Kit QR code" role="img" />
              </div>
              <div className="min-w-0 font-mono text-xs leading-relaxed text-white/70">
                {wallet.recoverySeed.match(/.{1,8}/g)!.map((g, k) => (
                  <span key={k} className="mr-1.5 inline-block">{g}</span>
                ))}
              </div>
            </div>
            <div className="mt-5 space-y-2">
              {["I wrote it down or printed it", "It is not stored only on this phone", "Nobody else has seen it"].map((t, k) => (
                <label key={t} className="glass flex cursor-pointer items-center gap-3 rounded-xl p-3 text-sm">
                  <input type="checkbox" className="size-4 accent-[oklch(0.84_0.13_188)]" checked={checks[k]} onChange={(e) => setChecks(checks.map((c, j) => (j === k ? e.target.checked : c)))} />
                  {t}
                </label>
              ))}
            </div>
            <Button className="mt-auto h-12 w-full rounded-2xl text-base" disabled={!checks.every(Boolean)} onClick={() => setI(6)}>
              Continue <ArrowRight data-icon="inline-end" />
            </Button>
          </motion.div>
        )}

        {i === 6 && wallet && (
          <motion.div key="6" {...slide} className="flex flex-1 flex-col items-center text-center">
            <motion.div initial={{ scale: 0 }} animate={{ scale: 1 }} transition={{ type: "spring", stiffness: 200, damping: 12 }} className="mt-6 grid size-24 place-items-center rounded-full bg-safe/15 ring-1 ring-safe/40">
              <ShieldCheck className="size-12 text-safe" />
            </motion.div>
            <h1 className="mt-8 font-display text-5xl">Your Lifeboat is live.</h1>
            <p className="mt-3 text-muted-foreground">It's on Stellar testnet. Big transfers already wait. For now you are also your own guardian: the guardian key is on this phone, so nobody else can veto or rescue yet. Invite someone you trust in Rules → Guardians.</p>
            <div className="glass mt-8 w-full space-y-2 rounded-2xl p-4 text-left text-sm">
              {[
                ["Lifeboat", wallet.txs.deploy, wallet.account],
                ["Vault", wallet.txs.vault, wallet.vault],
                ["Decoy", wallet.txs.decoy, wallet.decoy],
              ].map(([l, tx, id]) => (
                <a key={l} href={explorer(tx!)} target="_blank" rel="noreferrer" className="flex items-center justify-between rounded-lg px-2 py-1.5 hover:bg-white/5">
                  <span className="text-muted-foreground">{l}</span>
                  <span className="flex items-center gap-1.5 font-mono text-xs">{short(id, 5)} <ExternalLink className="size-3" /></span>
                </a>
              ))}
            </div>
            <Button className="mt-auto h-12 w-full rounded-2xl text-base" onClick={() => onDone(wallet)}>
              <KeyRound data-icon="inline-start" /> Open my wallet
            </Button>
          </motion.div>
        )}
      </AnimatePresence>
    </Shell>
  );
}
