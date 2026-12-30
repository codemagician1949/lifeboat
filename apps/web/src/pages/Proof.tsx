import { useEffect, useRef, useState } from "react";
import { Link } from "react-router-dom";
import { motion } from "framer-motion";
import { ArrowLeft, CheckCircle2, CircleDashed, ExternalLink, Loader2, RotateCw, XCircle } from "lucide-react";
import { runProof, type ProofCheck } from "@lifeboat/sdk";
import { Wordmark } from "@/components/brand";
import { Button, buttonVariants } from "@/components/ui/button";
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
 * Browser-only check: this page's Content-Security-Policy lists the only servers it may
 * contact, and the browser really refuses another one. That is what keeps a key typed
 * into "Move in" from being sent anywhere else.
 */
async function browserLock(): Promise<ProofCheck> {
  const claim = "This page can only talk to the servers it lists; your browser blocks the rest";
  const policy = document.querySelector('meta[http-equiv="Content-Security-Policy"]')?.getAttribute("content");
  if (!policy && import.meta.env.DEV) return { group: "app", claim, status: "skip", evidence: "the dev server (bun run demo) runs without the policy; open the live site or a production build (vite build && vite preview) to check it" };
  if (!policy) return { group: "app", claim, status: "fail", evidence: "no Content-Security-Policy on this page" };
  const connect = (policy.split(";").map((d) => d.trim()).find((d) => d.startsWith("connect-src")) ?? "").split(/\s+/).slice(2);
  const seen = new Promise<string>((res) => document.addEventListener("securitypolicyviolation", (e) => res(e.blockedURI), { once: true }));
  let sent = false;
  try {
    await fetch("https://example.com/?lifeboat-probe=1", { mode: "no-cors" });
    sent = true;
  } catch {}
  const blocked = sent ? null : await Promise.race([seen, new Promise<null>((r) => setTimeout(() => r(null), 3000))]);
  const hosts = connect.map((c) => c.replace(/^https?:\/\//, "")).join(", ");
  return blocked
    ? { group: "app", claim, status: "pass", evidence: `a test request to example.com was refused by your browser. Allowed besides this site: ${hosts}` }
    : { group: "app", claim, status: "fail", evidence: sent ? "a request to example.com went through" : "the request failed, but not because of the policy" };
}

/**
 * /proof: checks Lifeboat's claims from this browser against public sources
 * only (Stellar testnet RPC, Horizon, GitHub). Same code as `bun run proof`.
 */
export default function ProofPage() {
  const [checks, setChecks] = useState<ProofCheck[]>([]);
  const [running, setRunning] = useState(true); // it starts checking on load; never flash "0 of 0"
  const [err, setErr] = useState<string | null>(null);
  const started = useRef(false);

  const run = async () => {
    setChecks([]);
    setErr(null);
    setRunning(true);
    try {
      await runProof({ deployments, demo, cctp, zk, apiUrl: API }, (c) => setChecks((xs) => [...xs, c]));
      const lock = await browserLock();
      setChecks((xs) => [...xs, lock]);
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
  const skip = checks.filter((c) => c.status === "skip").length;
  const groups = [...new Set(checks.map((c) => c.group))];

  return (
    <div className="ocean-bg grain min-h-screen">
      <div className="mx-auto max-w-4xl px-5 py-8">
        <div className="flex items-center justify-between">
          <Link to="/"><Wordmark /></Link>
          <Link to="/" className={buttonVariants({ variant: "ghost" })}><ArrowLeft /> Home</Link>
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
            {!running && skip > 0 && <div className="text-sm text-muted-foreground">{skip} not checked (grey rows): nothing failed; run again later.</div>}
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
                    <a href={c.link} target="_blank" rel="noreferrer" className="-m-2 grid size-10 shrink-0 place-items-center rounded-lg text-muted-foreground hover:text-foreground" aria-label="Open the evidence">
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
