import { useEffect, useState } from "react";
import { AnimatePresence, motion } from "framer-motion";
import { Check, Clock, Coffee, ShieldAlert, ShieldCheck, Smartphone, Vault } from "lucide-react";
import { Logo } from "./brand";

/** An illustrative loop of the core story. Not live data: the live app is one click away. */
const scenes = [
  {
    key: "coffee",
    phone: "Mum",
    title: "Coffee, $4",
    sub: "Small payments are instant",
    tone: "safe",
    icon: Coffee,
    chip: "Sent instantly",
  },
  {
    key: "wait",
    phone: "Mum",
    title: "$900 to G…ROBR",
    sub: "Over the instant limit, so it waits 24h",
    tone: "wait",
    icon: Clock,
    chip: "Waits 23h 59m",
  },
  {
    key: "guardian",
    phone: "Tunde, London",
    title: "Transfer #12 is waiting",
    sub: "Copilot: risk 75/100. New recipient, late at night, 90% of savings.",
    tone: "danger",
    icon: ShieldAlert,
    chip: "Veto",
  },
  {
    key: "vetoed",
    phone: "Mum",
    title: "Tunde stopped it",
    sub: "The money never left. Rescue can only go to Mum's own vault.",
    tone: "safe",
    icon: ShieldCheck,
    chip: "Vetoed with ML-DSA",
  },
] as const;

const toneClass = {
  safe: "text-safe bg-safe/10 ring-safe/30",
  wait: "text-wait bg-wait/10 ring-wait/30",
  danger: "text-danger bg-danger/10 ring-danger/30",
};

export function PhoneDemo() {
  const [i, setI] = useState(0);
  useEffect(() => {
    const t = setInterval(() => setI((x) => (x + 1) % scenes.length), 3200);
    return () => clearInterval(t);
  }, []);
  const s = scenes[i]!;
  const Icon = s.icon;
  return (
    <div className="relative mx-auto w-[300px] sm:w-[320px]">
      <div className="absolute -inset-10 rounded-[60px] bg-[radial-gradient(closest-side,oklch(0.84_0.13_188/0.25),transparent)] blur-2xl" />
      <motion.div
        className="relative rounded-[44px] border border-white/10 bg-[oklch(0.14_0.03_245)] p-3 shadow-[0_40px_120px_-30px_oklch(0.05_0.03_250)]"
        animate={{ y: [0, -8, 0] }}
        transition={{ duration: 6, repeat: Infinity, ease: "easeInOut" }}
      >
        <div className="overflow-hidden rounded-[34px] bg-[linear-gradient(180deg,oklch(0.22_0.05_235),oklch(0.16_0.03_245))]">
          <div className="flex items-center justify-between px-6 pt-4 text-[11px] text-white/60">
            <span>9:41</span>
            <span className="h-5 w-20 rounded-full bg-black/60" />
            <span className="flex items-center gap-1">
              <Smartphone className="size-3" />
              <AnimatePresence mode="wait">
                <motion.span key={s.phone} initial={{ opacity: 0 }} animate={{ opacity: 1 }} exit={{ opacity: 0 }}>
                  {s.phone}
                </motion.span>
              </AnimatePresence>
            </span>
          </div>
          <div className="px-5 pb-6 pt-5">
            <div className="flex items-center gap-2 text-xs text-white/70">
              <Logo className="size-5" />
              <span>Protected by Lifeboat</span>
            </div>
            <div className="mt-4">
              <div className="text-[11px] uppercase tracking-widest text-white/40">Balance</div>
              <div className="font-display text-4xl tabular">$1,240.00</div>
              <div className="text-xs text-white/50">≈ ₦1,922,000</div>
            </div>
            <div className="mt-4 h-1.5 overflow-hidden rounded-full bg-white/10">
              <motion.div
                className="h-full rounded-full bg-safe"
                animate={{ width: s.key === "coffee" ? "96%" : "100%" }}
                transition={{ duration: 0.8 }}
              />
            </div>
            <div className="mt-1 text-[11px] text-white/50">$96 of $100 instant left today</div>

            <div className="relative mt-5 h-[168px]">
              <AnimatePresence mode="popLayout">
                <motion.div
                  key={s.key}
                  initial={{ opacity: 0, y: 24, scale: 0.96 }}
                  animate={{ opacity: 1, y: 0, scale: 1 }}
                  exit={{ opacity: 0, y: -24, scale: 0.96 }}
                  transition={{ type: "spring", stiffness: 260, damping: 26 }}
                  className="glass absolute inset-0 rounded-2xl p-4"
                >
                  <div className="flex items-start gap-3">
                    <div className={`grid size-10 place-items-center rounded-xl ring-1 ${toneClass[s.tone]}`}>
                      <Icon className="size-5" />
                    </div>
                    <div className="min-w-0">
                      <div className="font-medium">{s.title}</div>
                      <div className="mt-0.5 text-xs leading-relaxed text-white/60">{s.sub}</div>
                    </div>
                  </div>
                  <div className="mt-4 flex items-center justify-between">
                    <span className={`inline-flex items-center gap-1.5 rounded-full px-2.5 py-1 text-xs ring-1 ${toneClass[s.tone]}`}>
                      {s.tone === "safe" ? <Check className="size-3" /> : s.tone === "wait" ? <Clock className="size-3" /> : <ShieldAlert className="size-3" />}
                      {s.chip}
                    </span>
                    {s.key === "guardian" && (
                      <motion.span
                        className="rounded-full bg-danger px-3 py-1 text-xs font-medium text-white"
                        animate={{ scale: [1, 1.08, 1] }}
                        transition={{ duration: 1.2, repeat: Infinity }}
                      >
                        Veto
                      </motion.span>
                    )}
                    {s.key === "vetoed" && <Vault className="size-4 text-white/50" />}
                  </div>
                </motion.div>
              </AnimatePresence>
            </div>
            <div className="mt-4 flex justify-center gap-1.5">
              {scenes.map((x, j) => (
                <span key={x.key} className={`h-1 rounded-full transition-all ${j === i ? "w-6 bg-safe" : "w-2 bg-white/20"}`} />
              ))}
            </div>
          </div>
        </div>
      </motion.div>
    </div>
  );
}
