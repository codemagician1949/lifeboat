/**
 * Parent mode: large text, three big buttons (Send, Receive, Help), in the
 * reader's language. "Help" freezes the account with the device's
 * freeze-only key and alerts the guardian.
 */
import { useState } from "react";
import { motion } from "framer-motion";
import { ArrowDownLeft, ArrowUpRight, Check, LifeBuoy, Loader2, ShieldCheck } from "lucide-react";
import { toast } from "sonner";
import { client, freezeKey, type Session, type Snapshot, type Wallet } from "@/lib/lifeboat";
import { ngn, usd } from "@/lib/format";
import { friendlyError } from "@/lib/errors";
import { setParentMode, useI18n } from "@/lib/i18n";
import { cn } from "@/lib/utils";

export function ParentHome({ session, wallet, snap, onSend, onReceive, refresh }: { session: Session; wallet: Wallet; snap?: Snapshot; onSend: () => void; onReceive: () => void; refresh: () => void }) {
  const { t } = useI18n();
  const [busy, setBusy] = useState(false);
  const frozen = snap?.status.frozen;

  const help = async () => {
    setBusy(true);
    try {
      const c = await client(session.account);
      if (!frozen) await (session.mode === "owner" && wallet.freezeSeed ? c.freezeWithKey(freezeKey(wallet)) : c.freezeAsOwner(session.owner));
      toast.success(t("parent.helpDone"), { duration: 8000 });
      refresh();
    } catch (e) {
      toast.error(friendlyError(e));
    } finally {
      setBusy(false);
    }
  };

  const big = "flex w-full items-center gap-5 rounded-[28px] px-6 py-7 text-left text-3xl font-medium ring-1 active:scale-[0.98] transition-transform";
  return (
    <div className="space-y-5 pb-10 pt-2">
      <div className="glass rounded-[32px] p-7">
        <div className="flex items-center gap-2 text-lg text-safe">
          <ShieldCheck className="size-6" /> {t("home.protected")}
        </div>
        <div className="mt-5 text-xl text-muted-foreground">{t("parent.youHave")}</div>
        <div className="font-display text-6xl leading-tight tabular">{snap ? usd(snap.balanceUsd) : "…"}</div>
        <div className="mt-1 text-2xl text-muted-foreground tabular">{snap ? ngn(snap.balanceUsd) : ""}</div>
        <div className="mt-5 text-lg leading-snug text-muted-foreground">{frozen ? t("home.frozenDesc") : t("parent.safeLine")}</div>
      </div>

      <motion.button whileTap={{ scale: 0.98 }} onClick={onSend} disabled={frozen} className={cn(big, "bg-primary text-primary-foreground ring-primary/40 disabled:opacity-40")}>
        <ArrowUpRight className="size-10" /> {t("home.send")}
      </motion.button>
      <motion.button whileTap={{ scale: 0.98 }} onClick={onReceive} className={cn(big, "glass ring-white/15")}>
        <ArrowDownLeft className="size-10 text-safe" /> {t("home.receive")}
      </motion.button>
      <motion.button whileTap={{ scale: 0.98 }} onClick={help} disabled={busy} className={cn(big, frozen ? "bg-safe/15 ring-safe/40" : "bg-danger/15 ring-danger/40")}>
        {busy ? <Loader2 className="size-10 animate-spin" /> : frozen ? <Check className="size-10 text-safe" /> : <LifeBuoy className="size-10 text-danger" />}
        <span>
          {t("parent.help")}
          <span className="mt-1 block text-lg font-normal text-muted-foreground">{frozen ? t("home.frozen") : t("parent.helpDesc")}</span>
        </span>
      </motion.button>

      <button className="w-full py-3 text-base text-muted-foreground underline-offset-4 hover:underline" onClick={() => setParentMode(false)}>
        {t("parent.exit")}
      </button>
    </div>
  );
}
