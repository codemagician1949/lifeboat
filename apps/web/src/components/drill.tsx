/**
 * Practice mode drills (testnet, fake money). A floating coach walks the user
 * through a robbery drill (duress PIN → decoy → silent freeze → guardian
 * rescue) and a phone-theft drill (big transfer waits, contact-add waits,
 * guardian vetoes both). Each step advances only when the chain shows it
 * happened.
 */
import { useEffect, useSyncExternalStore } from "react";
import { AnimatePresence, motion } from "framer-motion";
import { GraduationCap, PartyPopper, Smartphone, Swords, X } from "lucide-react";
import { snapshot, usePoll, type Wallet } from "@/lib/lifeboat";
import { localLog } from "@/pages/Wallet";
import { Button } from "@/components/ui/button";

export type DrillKind = "robbery" | "theft";
interface DrillState {
  kind: DrillKind;
  step: number;
  startedAt: number;
  base: { decoyTx: number; pending: number; props: number };
}

const KEY = "lifeboat.drill";
const ls = new Set<() => void>();
const read = (): DrillState | null => {
  try {
    return JSON.parse(localStorage.getItem(KEY) ?? "null");
  } catch {
    return null;
  }
};
let cache = typeof localStorage !== "undefined" ? localStorage.getItem(KEY) : null;
const snap = () => {
  const now = localStorage.getItem(KEY);
  if (now !== cache) cache = now;
  return cache;
};
const write = (s: DrillState | null) => {
  if (s) localStorage.setItem(KEY, JSON.stringify(s));
  else localStorage.removeItem(KEY);
  ls.forEach((f) => f());
};
export const useDrill = () => {
  const raw = useSyncExternalStore((f) => (ls.add(f), () => ls.delete(f)), snap, () => null);
  return raw ? (JSON.parse(raw) as DrillState) : null;
};

export async function startDrill(kind: DrillKind, wallet: Wallet) {
  const s = await snapshot(wallet.account);
  write({
    kind,
    step: 0,
    startedAt: Date.now(),
    base: { decoyTx: localLog(wallet.decoy).length, pending: s.pending.length, props: s.status.open_proposals },
  });
}
export const stopDrill = () => write(null);

const STEPS: Record<DrillKind, { title: string; body: string }[]> = {
  robbery: [
    { title: "A robber demands money", body: "\"Open your wallet and send it. Now.\" Tap the lock at the top, then enter your DURESS PIN." },
    { title: "This is the decoy", body: "It looks exactly like your wallet and holds real money. Hand it over: send the robber (Stranger) $5." },
    { title: "Robber gone. Now lock again", body: "While you were in the decoy, your real Lifeboat froze silently and your guardian got an alert. Lock, then enter your REAL PIN." },
    { title: "Be the guardian: rescue", body: "Your account shows Frozen. Open the Guardian tab and press Rescue: everything moves to your vault, and only there." },
  ],
  theft: [
    { title: "A thief has your unlocked phone", body: "They try to drain it. Press Send, pick Stranger and enter $200. Watch: it can't go instantly. It waits." },
    { title: "They try a backdoor", body: "Next they add themselves as a trusted contact. Go to Rules → Add a trusted contact, paste any G… address and propose it. It waits 24h too." },
    { title: "Be the guardian: veto both", body: "Your guardian's phone has buzzed twice. Open the Guardian tab: veto the transfer, then veto the rule change." },
  ],
};

export function DrillCoach({ wallet, mode }: { wallet: Wallet; mode: "owner" | "decoy" | null }) {
  const d = useDrill();
  const s = usePoll(() => (d ? snapshot(wallet.account) : Promise.resolve(null)), [wallet.account, d?.kind, d?.step], 5000);

  useEffect(() => {
    if (!d) return;
    const x = s.data;
    let next = d.step;
    if (d.kind === "robbery") {
      if (d.step === 0 && mode === "decoy") next = 1;
      if (d.step === 1 && localLog(wallet.decoy).length > d.base.decoyTx) next = 2;
      if (d.step === 2 && mode === "owner") next = 3;
      if (d.step === 3 && x && x.status.frozen && x.balance === 0n) next = 4;
    } else if (x) {
      if (d.step === 0 && x.pending.length > d.base.pending) next = 1;
      if (d.step === 1 && x.status.open_proposals > d.base.props) next = 2;
      if (d.step === 2 && x.pending.length <= d.base.pending && x.status.open_proposals <= d.base.props) next = 3;
    }
    if (next !== d.step) write({ ...d, step: next });
  }, [d, s.data, mode, wallet.decoy]);

  if (!d) return null;
  const steps = STEPS[d.kind];
  const done = d.step >= steps.length;
  const step = steps[Math.min(d.step, steps.length - 1)]!;
  const Icon = d.kind === "robbery" ? Swords : Smartphone;

  return (
    <div className="pointer-events-none fixed inset-x-0 top-3 z-50 flex justify-center px-3">
      <AnimatePresence mode="wait">
        <motion.div
          key={`${d.kind}${d.step}`}
          initial={{ opacity: 0, y: -16, scale: 0.97 }}
          animate={{ opacity: 1, y: 0, scale: 1 }}
          exit={{ opacity: 0, y: -10 }}
          className="pointer-events-auto w-full max-w-md rounded-2xl bg-[oklch(0.21_0.045_250)] p-4 shadow-[0_20px_60px_-10px_rgb(0_0_0/0.8)] ring-1 ring-wait/40"
        >
          <div className="flex items-start gap-3">
            <div className="grid size-9 shrink-0 place-items-center rounded-xl bg-wait/15 text-wait ring-1 ring-wait/30">{done ? <PartyPopper className="size-5" /> : <Icon className="size-5" />}</div>
            <div className="min-w-0 flex-1">
              <div className="flex items-center gap-2 text-[11px] uppercase tracking-wider text-wait">
                <GraduationCap className="size-3.5" /> {d.kind === "robbery" ? "Robbery drill" : "Phone-theft drill"} · {done ? "done" : `step ${d.step + 1}/${steps.length}`}
              </div>
              <div className="mt-0.5 font-medium">{done ? "Drill complete" : step.title}</div>
              <div className="mt-0.5 text-sm text-muted-foreground">
                {done
                  ? d.kind === "robbery"
                    ? "The robber got a small decoy balance; everything else is in your vault. To reset: Rules → Unfreeze with guardian, then Your vault → Withdraw."
                    : "Nothing left. Big transfers wait, backdoors wait, and one guardian tap stopped both."
                  : step.body}
              </div>
              <div className="mt-2 flex gap-1">
                {steps.map((_, i) => (
                  <span key={i} className={i < d.step ? "h-1 flex-1 rounded-full bg-safe" : i === d.step ? "h-1 flex-1 rounded-full bg-wait" : "h-1 flex-1 rounded-full bg-white/10"} />
                ))}
              </div>
            </div>
            <button onClick={stopDrill} className="-m-2 grid size-10 shrink-0 place-items-center rounded-lg text-muted-foreground hover:text-foreground" aria-label="End drill">
              <X className="size-4" />
            </button>
          </div>
          {done && (
            <Button size="sm" className="mt-3 w-full" onClick={stopDrill}>
              Finish
            </Button>
          )}
        </motion.div>
      </AnimatePresence>
    </div>
  );
}

export const drillRead = read;
