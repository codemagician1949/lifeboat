import { useEffect, useState } from "react";
import { motion, useAnimationControls } from "framer-motion";
import { Delete } from "lucide-react";
import { Logo } from "@/components/brand";
import { client, freezeKey, pinHash, type Wallet } from "@/lib/lifeboat";
import { cn } from "@/lib/utils";
import { useI18n } from "@/lib/i18n";

/**
 * The PIN screen. The everyday PIN opens the real wallet; the duress PIN
 * opens the decoy, which looks identical, and in the background the
 * freeze-only key freezes the real Lifeboat (guardians are alerted by the
 * frozen event). Nothing on screen differs between the two.
 */
export default function Lock({ wallet, onUnlock }: { wallet: Wallet; onUnlock: (mode: "owner" | "decoy") => void }) {
  const [pin, setPin] = useState("");
  const [bad, setBad] = useState(false);
  const shake = useAnimationControls();
  const { t } = useI18n();

  const press = async (d: string) => {
    if (pin.length >= 4) return;
    const next = pin + d;
    setPin(next);
    setBad(false);
    if (next.length < 4) return;
    const h = await pinHash(next, wallet.account);
    if (h === wallet.pinHash) return onUnlock("owner");
    if (h === wallet.duressHash) {
      // Silent: no await, no toast, no error surface.
      void client(wallet.account)
        .then((c) => c.freezeWithKey(freezeKey(wallet)))
        .then((r) => sessionStorage.setItem("lifeboat.duressFreeze", r.hash))
        .catch(() => sessionStorage.setItem("lifeboat.duressFreeze", "failed"));
      return onUnlock("decoy");
    }
    setBad(true);
    await shake.start({ x: [0, -12, 12, -8, 8, 0], transition: { duration: 0.4 } });
    setPin("");
  };

  // Typing on a keyboard works too: digits (top row or numpad), Backspace/Delete, Escape clears.
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.metaKey || e.ctrlKey || e.altKey) return;
      if (/^[0-9]$/.test(e.key)) {
        e.preventDefault();
        void press(e.key);
      } else if (e.key === "Backspace" || e.key === "Delete") {
        e.preventDefault();
        setPin((p) => (p.length >= 4 ? p : p.slice(0, -1)));
      } else if (e.key === "Escape") {
        setPin((p) => (p.length >= 4 ? p : ""));
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  });

  return (
    <div className="ocean-bg grain flex min-h-screen flex-col items-center justify-center px-6">
      <Logo className="size-14" animate />
      <div className="mt-6 font-display text-3xl">{t("lock.welcome")}</div>
      <div className="mt-1 text-sm text-muted-foreground">{t("lock.enterPin")}</div>
      <motion.div animate={shake} className="mt-8 flex gap-4">
        {[0, 1, 2, 3].map((k) => (
          <motion.span
            key={k}
            animate={{ scale: pin.length > k ? 1.15 : 1 }}
            className={cn("size-4 rounded-full ring-1", pin.length > k ? (bad ? "bg-danger ring-danger" : "bg-safe ring-safe") : "ring-white/30")}
          />
        ))}
      </motion.div>
      <div className="mt-10 grid w-full max-w-[300px] grid-cols-3 gap-4">
        {["1", "2", "3", "4", "5", "6", "7", "8", "9", "", "0", "⌫"].map((k, i) =>
          k === "" ? (
            <span key={i} />
          ) : (
            <motion.button
              key={i}
              whileTap={{ scale: 0.9 }}
              onClick={() => (k === "⌫" ? setPin(pin.slice(0, -1)) : press(k))}
              className="glass grid h-16 place-items-center rounded-2xl text-2xl font-light"
              aria-label={k === "⌫" ? "Delete" : k}
            >
              {k === "⌫" ? <Delete className="size-5" /> : k}
            </motion.button>
          ),
        )}
      </div>
    </div>
  );
}
