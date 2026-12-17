import { useEffect, useRef, useState } from "react";
import { Link } from "react-router-dom";
import { motion } from "framer-motion";
import { ArrowLeft, CheckCircle2, CircleDashed, ExternalLink, Loader2, RotateCw, XCircle } from "lucide-react";
import { runProof, type ProofCheck } from "@lifeboat/sdk";
import { Wordmark } from "@/components/brand";
import { Button } from "@/components/ui/button";
import { API } from "@/lib/api";
import deployments from "../../../../deployments/testnet.json";
import demo from "../../../../deployments/testnet-demo.json";
import cctp from "../../../../deployments/testnet-cctp.json";
import zk from "../../../../deployments/testnet-zk.json";

const GROUPS: Record<string, string> = {
  build: "The code on-chain is the attested release",
  factory: "The factory keeps no power",
  demo: "The demo really happened, and money went only where we say",
  live: "The contracts agree right now",
  app: "This app uses those contracts",
  ci: "The tests pass",
};

/**
 * /proof: checks Lifeboat's claims from this browser against public sources
 * only (Stellar testnet RPC, Horizon, GitHub). Same code as `bun run proof`.
 */
export default function ProofPage() {
  const [checks, setChecks] = useState<ProofCheck[]>([]);
  const [running, setRunning] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const started = useRef(false);

  const run = async () => {
    setChecks([]);
    setErr(null);
    setRunning(true);
    try {
      await runProof({ deployments, demo, cctp, zk, apiUrl: API }, (c) => setChecks((xs) => [...xs, c]));
    } catch (e) {
      setErr(e instanceof Error ? e.message : String(e));
    } finally {
      setRunning(false);
    }
  };
  useEffect(() => {
    if (started.current) return;
    started.current = true;
    void run();
  }, []);

  const pass = checks.filter((c) => c.status === "pass").length;
  const fail = checks.filter((c) => c.status === "fail").length;
  const groups = [...new Set(checks.map((c) => c.group))];

  return (
    <div className="ocean-bg grain min-h-screen">
      <div className="mx-auto max-w-4xl px-5 py-8">
        <div className="flex items-center justify-between">
          <Link to="/"><Wordmark /></Link>
          <Link to="/"><Button variant="ghost"><ArrowLeft /> Home</Button></Link>
        </div>
        <motion.h1 initial={{ opacity: 0, y: 12 }} animate={{ opacity: 1, y: 0 }} className="mt-14 font-display text-5xl md:text-6xl">
          Don't trust us. Check.
        </motion.h1>
        <p className="mt-3 max-w-2xl text-muted-foreground">
          Your browser is checking each claim below right now, straight from the Stellar testnet (Soroban RPC and Horizon) and GitHub.
          No wallet, no keys, nothing installed. The same checks run with <code className="rounded bg-white/10 px-1.5">bun run proof</code>.
          Demo transactions are from the recorded run of {new Date(demo.ranAt).toUTCString().replace(" GMT", " UTC")}.
        </p>

        <div className="glass mt-8 flex items-center gap-4 rounded-3xl p-5" data-testid="proof-summary">
          {running ? <Loader2 className="size-7 animate-spin text-safe" /> : fail ? <XCircle className="size-7 text-danger" /> : <CheckCircle2 className="size-7 text-safe" />}
          <div className="flex-1">
            <div className="font-display text-3xl tabular">
              {running ? `Checking… ${checks.length}` : `${pass} of ${checks.length} claims check out`}
            </div>
            {!running && fail > 0 && <div className="text-sm text-danger">{fail} failed: see the red rows below.</div>}
            {err && <div className="text-sm text-danger">{err}</div>}
          </div>
          <Button variant="ghost" disabled={running} onClick={() => void run()}><RotateCw /> Run again</Button>
        </div>

        {groups.map((g) => (
          <section key={g} className="mt-8">
            <h2 className="text-xs uppercase tracking-[0.2em] text-muted-foreground">{GROUPS[g] ?? g}</h2>
            <div className="mt-3 space-y-2">
              {checks.filter((c) => c.group === g).map((c, i) => (
                <motion.div
                  key={c.claim + i}
                  initial={{ opacity: 0, y: 8 }}
                  animate={{ opacity: 1, y: 0 }}
                  className="glass flex items-start gap-3 rounded-2xl p-4"
                  data-testid={`proof-${c.status}`}
                >
                  {c.status === "pass" ? <CheckCircle2 className="mt-0.5 size-5 shrink-0 text-safe" /> : c.status === "fail" ? <XCircle className="mt-0.5 size-5 shrink-0 text-danger" /> : <CircleDashed className="mt-0.5 size-5 shrink-0 text-muted-foreground" />}
                  <div className="min-w-0 flex-1">
                    <div className="font-medium">{c.claim}</div>
                    <div className="mt-0.5 break-words font-mono text-xs text-muted-foreground">{c.evidence}</div>
                  </div>
                  {c.link && (
                    <a href={c.link} target="_blank" rel="noreferrer" className="shrink-0 text-muted-foreground hover:text-foreground" aria-label="Open the evidence">
                      <ExternalLink className="size-4" />
                    </a>
                  )}
                </motion.div>
              ))}
            </div>
          </section>
        ))}

        <p className="mt-10 text-sm text-muted-foreground">
          Refusals (over-cap, too early, frozen, not a guardian) can't be shown as on-chain transactions, because the contract rejects them before anything is submitted. They are replayed by{" "}
          <code className="rounded bg-white/10 px-1.5">bun run demo:e2e</code> and covered by named tests in the{" "}
          <a className="underline" href="https://github.com/codemagician1949/lifeboat/blob/main/docs/THREAT-MODEL.md" target="_blank" rel="noreferrer">threat model</a>.
        </p>
      </div>
    </div>
  );
}
