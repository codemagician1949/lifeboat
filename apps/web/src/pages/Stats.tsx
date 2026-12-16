import { Link } from "react-router-dom";
import { motion } from "framer-motion";
import { ArrowLeft, Ban, Clock, FastForward, Radar, Scale, Snowflake, Timer, Users, Vault } from "lucide-react";
import { Wordmark } from "@/components/brand";
import { Button } from "@/components/ui/button";
import { API } from "@/lib/api";
import { usePoll } from "@/lib/hooks";
import { usd } from "@/lib/format";

interface Stats {
  accounts: number;
  queued: number;
  vetoed: number;
  earlyApproved: number;
  frozen: number;
  rescued: number;
  adminVetoed: number;
  scamReports?: number;
  appeals?: number;
  usdHeldForReview: number;
  medianVetoSeconds: number | null;
}

export default function StatsPage() {
  const { data, error } = usePoll<Stats>(async () => (await fetch(`${API}/stats`)).json(), [], 10000);
  const cards = data
    ? [
        { icon: Users, l: "Lifeboats", v: data.accounts.toLocaleString() },
        { icon: Clock, l: "Transfers held for review", v: data.queued.toLocaleString() },
        { icon: Ban, l: "Vetoed by guardians", v: (data.vetoed + data.adminVetoed).toLocaleString() },
        { icon: Snowflake, l: "Freezes", v: data.frozen.toLocaleString() },
        { icon: Vault, l: "Rescues to a vault", v: data.rescued.toLocaleString() },
        { icon: FastForward, l: "Released early by guardians", v: data.earlyApproved.toLocaleString() },
        { icon: Radar, l: "Scam-radar reports", v: (data.scamReports ?? 0).toLocaleString() },
        { icon: Scale, l: "Appeals filed", v: (data.appeals ?? 0).toLocaleString() },
        { icon: Timer, l: "Median time to veto", v: data.medianVetoSeconds == null ? "—" : data.medianVetoSeconds < 120 ? `${Math.round(data.medianVetoSeconds)}s` : `${Math.round(data.medianVetoSeconds / 60)}m` },
      ]
    : [];
  return (
    <div className="ocean-bg grain min-h-screen">
      <div className="mx-auto max-w-5xl px-5 py-8">
        <div className="flex items-center justify-between">
          <Link to="/"><Wordmark /></Link>
          <Link to="/"><Button variant="ghost"><ArrowLeft /> Home</Button></Link>
        </div>
        <motion.h1 initial={{ opacity: 0, y: 12 }} animate={{ opacity: 1, y: 0 }} className="mt-14 font-display text-5xl md:text-6xl">
          Every veto, counted.
        </motion.h1>
        <p className="mt-3 max-w-xl text-muted-foreground">
          Live numbers from the Lifeboat indexer. <span className="text-wait">Testnet only</span>: these are practice accounts and demo runs, not real users. Covers the RPC's retention window (about 7 days). Scam-radar reports are advisory: they warn, they never block or move money.
        </p>
        {error && <div className="mt-8 text-danger">Backend unavailable: {error}</div>}
        {data && (
          <motion.div initial={{ opacity: 0, y: 12 }} animate={{ opacity: 1, y: 0 }} className="glass mt-10 rounded-3xl p-6">
            <div className="text-sm text-muted-foreground">Value held for a human check</div>
            <div className="font-display text-6xl tabular text-gradient">{usd(data.usdHeldForReview, 0)}</div>
          </motion.div>
        )}
        <div className="mt-5 grid grid-cols-2 gap-4 md:grid-cols-3">
          {cards.map((c, i) => (
            <motion.div key={c.l} initial={{ opacity: 0, y: 12 }} animate={{ opacity: 1, y: 0 }} transition={{ delay: i * 0.05 }} className="glass rounded-3xl p-6">
              <c.icon className="size-5 text-safe" />
              <div className="mt-6 font-display text-5xl tabular">{c.v}</div>
              <div className="mt-1 text-sm text-muted-foreground">{c.l}</div>
            </motion.div>
          ))}
        </div>
      </div>
    </div>
  );
}
