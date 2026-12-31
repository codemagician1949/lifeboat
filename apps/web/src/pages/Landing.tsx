import { useEffect, useState } from "react";
import { Link } from "react-router-dom";
import { motion, useScroll, useTransform } from "framer-motion";
import {
  ArrowRight,
  BadgeCheck,
  Banknote,
  Clock,
  ExternalLink,
  Eye,
  HandCoins,
  HeartHandshake,
  KeyRound,
  Landmark,
  Lock,
  ShieldAlert,
  ShieldCheck,
  Siren,
  Sparkles,
  Undo2,
  Vault,
  Wallet,
} from "lucide-react";
import { buttonVariants } from "@/components/ui/button";
import { cn } from "@/lib/utils";
import { Badge } from "@/components/ui/badge";
import { Github, Glow, Logo, Waves, Wordmark } from "@/components/brand";
import { PhoneDemo } from "@/components/phone-demo";
import { API, type Config } from "@/lib/api";
import { contractLink, short } from "@/lib/format";
// The recorded demo run: the same accounts /proof checks and the demo transactions use.
import demoRun from "../../../../deployments/testnet-demo.json";

const GITHUB = "https://github.com/codemagician1949/lifeboat";

const fade = {
  initial: { opacity: 0, y: 24 },
  whileInView: { opacity: 1, y: 0 },
  viewport: { once: true, margin: "-80px" },
  transition: { duration: 0.6, ease: [0.22, 1, 0.36, 1] as const },
};

// First-screen items animate on load: whileInView with a negative margin left the
// hero buttons invisible on short screens (iPhone Safari) until the user scrolled.
const heroFade = { initial: fade.initial, animate: fade.whileInView, transition: fade.transition };

function Nav() {
  return (
    <header className="fixed inset-x-0 top-0 z-50">
      <div className="mx-auto mt-3 flex max-w-6xl items-center justify-between rounded-2xl px-4 py-2.5 glass">
        <Link to="/">
          <Wordmark />
        </Link>
        <nav className="hidden items-center gap-4 text-sm text-muted-foreground md:flex [&>a]:inline-block [&>a]:px-1 [&>a]:py-2.5">
          <a href="#promises" className="hover:text-foreground">How it works</a>
          <a href="#story" className="hover:text-foreground">One chance</a>
          <a href="#security" className="hover:text-foreground">Security</a>
          <a href="#live" className="hover:text-foreground">Live on testnet</a>
          <Link to="/stats" className="hover:text-foreground">Stats</Link>
          <Link to="/proof" className="hover:text-foreground">Proof</Link>
        </nav>
        <div className="flex items-center gap-2">
          <a href={GITHUB} target="_blank" rel="noreferrer" aria-label="GitHub" className={cn(buttonVariants({ variant: "ghost", size: "icon" }), "hidden sm:inline-flex")}>
              <Github />
            </a>
          <Link to="/app" className={cn(buttonVariants(), "h-9 rounded-xl px-4")}>
              Try it <ArrowRight data-icon="inline-end" />
            </Link>
        </div>
      </div>
    </header>
  );
}

function Hero() {
  const { scrollY } = useScroll();
  const y = useTransform(scrollY, [0, 600], [0, 120]);
  return (
    <section className="relative overflow-hidden pb-28 pt-28 sm:pt-36 md:pt-44">
      <Glow className="-left-40 top-10 h-[420px] w-[420px] bg-[oklch(0.5_0.15_200/0.25)]" />
      <Glow className="-right-20 top-40 h-[380px] w-[380px] bg-[oklch(0.55_0.13_70/0.15)]" />
      <div className="relative mx-auto grid max-w-6xl items-center gap-16 px-5 md:grid-cols-[1.15fr_1fr]">
        <div>
          <motion.div {...heroFade}>
            <Badge variant="outline" className="mb-6 gap-1.5 rounded-full border-safe/30 bg-safe/10 px-3 py-1 text-safe">
              <span className="size-1.5 animate-pulse rounded-full bg-safe" /> Live on Stellar testnet
            </Badge>
          </motion.div>
          <motion.h1 {...heroFade} transition={{ ...heroFade.transition, delay: 0.05 }} className="font-display text-[2.75rem] leading-[1.02] tracking-tight sm:text-6xl md:text-7xl">
            Crypto has no <span className="italic text-white/60">undo</span> button.
            <br />
            <span className="text-gradient">Lifeboat adds one.</span>
          </motion.h1>
          <motion.p {...heroFade} transition={{ ...heroFade.transition, delay: 0.12 }} className="mt-6 max-w-xl text-lg leading-relaxed text-muted-foreground">
            A Stellar smart wallet for families. Big transfers wait, and someone you trust can stop them. A duress PIN opens a
            believable decoy. And if the worst happens, your money can only be rescued to <em>your own</em> vault.
          </motion.p>
          <motion.div {...heroFade} transition={{ ...heroFade.transition, delay: 0.18 }} className="mt-9 flex flex-wrap items-center gap-3">
            <Link to="/app" className={cn(buttonVariants(), "h-12 rounded-2xl px-6 text-base shadow-[0_10px_40px_-10px_oklch(0.84_0.13_188/0.7)]")}>
                Try the 2-minute practice <ArrowRight data-icon="inline-end" />
              </Link>
            <Link to="/proof" className={cn(buttonVariants({ variant: "outline" }), "h-12 rounded-2xl px-6 text-base")}>
                Check the claims on-chain
              </Link>
          </motion.div>
          <motion.ol {...heroFade} transition={{ ...heroFade.transition, delay: 0.24 }} aria-label="The whole story" className="mt-10 grid max-w-xl gap-x-6 gap-y-1.5 text-sm text-muted-foreground sm:grid-cols-2" data-testid="core-story">
            {[
              "A big transfer waits (24–72h)",
              "Your guardian can veto it",
              "A duress PIN opens a funded decoy",
              "…and sends a freeze for the real wallet (confirmed on-chain in seconds)",
              "Rescue pays only your own vault",
              <>You can check every step on <Link to="/proof" className="underline underline-offset-4 hover:text-foreground">/proof</Link></>,
            ].map((t, i) => (
              <li key={i} className="flex items-baseline gap-2">
                <span className="grid size-5 shrink-0 place-items-center rounded-full bg-safe/15 text-[11px] text-safe tabular">{i + 1}</span>
                <span>{t}</span>
              </li>
            ))}
          </motion.ol>
        </div>
        <motion.div style={{ y }} initial={{ opacity: 0, scale: 0.94 }} animate={{ opacity: 1, scale: 1 }} transition={{ duration: 0.9, ease: [0.22, 1, 0.36, 1] }}>
          <PhoneDemo />
        </motion.div>
      </div>
      <Waves />
    </section>
  );
}

const promises = [
  {
    icon: Undo2,
    tone: "wait",
    title: "An undo window",
    body: "Coffee goes through instantly, and that payment is final. Anything over your daily limit waits 24 to 72 hours, and while it waits your guardian, say your son in London, can veto it with one tap.",
    foot: "Catches robbery, scams and wallet drainers",
  },
  {
    icon: Siren,
    tone: "danger",
    title: "A duress PIN",
    body: "Forced to open your wallet? Your duress PIN opens a real decoy wallet with a small balance, and silently sends a freeze for the real one (retried until it's confirmed on-chain) and alerts your guardian.",
    foot: "Hand over the decoy. Don't resist.",
  },
  {
    icon: Vault,
    tone: "safe",
    title: "Rescue only to your vault",
    body: "A guardian can freeze and rescue, but never choose where money goes: a rescue can only land in the vault you committed at setup, which needs two keys to open.",
    foot: "A guardian can never choose where your money goes",
  },
] as const;

const toneRing = { safe: "text-safe bg-safe/10 ring-safe/25", wait: "text-wait bg-wait/10 ring-wait/25", danger: "text-danger bg-danger/10 ring-danger/25" };

function Promises() {
  return (
    <section id="promises" className="relative mx-auto max-w-6xl px-5 py-24">
      <motion.div {...fade} className="max-w-2xl">
        <div className="text-sm uppercase tracking-[0.2em] text-safe">What's new</div>
        <h2 className="mt-3 font-display text-4xl md:text-5xl">Three protections, built into the account itself.</h2>
        <p className="mt-4 text-muted-foreground">
          Not an app-level setting a thief can switch off: the rules live in the smart contract, and every rule change is delayed and visible to your guardians.
        </p>
      </motion.div>
      <div className="mt-14 grid gap-5 md:grid-cols-3">
        {promises.map((p, i) => (
          <motion.div
            key={p.title}
            {...fade}
            transition={{ ...fade.transition, delay: i * 0.08 }}
            whileHover={{ y: -6 }}
            className="glass group relative overflow-hidden rounded-3xl p-7"
          >
            <div className={`grid size-12 place-items-center rounded-2xl ring-1 ${toneRing[p.tone]}`}>
              <p.icon className="size-6" />
            </div>
            <h3 className="mt-6 font-display text-3xl">{p.title}</h3>
            <p className="mt-3 leading-relaxed text-muted-foreground">{p.body}</p>
            <div className="mt-6 border-t border-white/5 pt-4 text-sm text-white/70">{p.foot}</div>
            <div className="pointer-events-none absolute -right-16 -top-16 size-40 rounded-full bg-white/5 opacity-0 blur-2xl transition-opacity group-hover:opacity-100" />
          </motion.div>
        ))}
      </div>
    </section>
  );
}

const story = [
  { t: "21:47", icon: Siren, tone: "danger", title: "A \"one chance\" robbery", body: "Mum is forced to open her wallet and send everything." },
  { t: "21:48", icon: Lock, tone: "wait", title: "She enters her duress PIN", body: "A real decoy wallet opens. Real money lands. The robber leaves." },
  { t: "21:48", icon: ShieldAlert, tone: "danger", title: "The real wallet freezes, silently", body: "Her freeze-only key sends a freeze in the background, confirmed on Stellar seconds later. Nothing on screen gives it away." },
  { t: "21:49", icon: Sparkles, tone: "safe", title: "Tunde's phone buzzes in London", body: "The Copilot explains: new recipient, late night, 90% of savings. Risk 75/100." },
  { t: "21:52", icon: ShieldCheck, tone: "safe", title: "Veto, then rescue to the vault", body: "He signs with his guardian key. Funds can only go to Mum's own vault." },
] as const;

function Story() {
  return (
    <section id="story" className="relative py-24">
      <div className="mx-auto grid max-w-6xl gap-14 px-5 md:grid-cols-[1fr_1.1fr]">
        <motion.div {...fade} className="md:sticky md:top-32 md:h-fit">
          <div className="text-sm uppercase tracking-[0.2em] text-wait">Who it's for</div>
          <h2 className="mt-3 font-display text-4xl md:text-5xl">For the parents who receive the remittances.</h2>
          <p className="mt-5 leading-relaxed text-muted-foreground">
            Families sending dollars home rely on parents who are the most exposed to scams, phone theft and forced transfers. With
            Lifeboat, <span className="text-foreground">"your son in London is your guardian."</span>
          </p>
          <div className="mt-8 grid grid-cols-3 gap-3 text-sm">
            {[
              { icon: HeartHandshake, l: "Remittance families" },
              { icon: HandCoins, l: "Dollar savers" },
              { icon: Wallet, l: "Any Stellar wallet (SDK)" },
            ].map((x) => (
              <div key={x.l} className="glass rounded-2xl p-4">
                <x.icon className="size-5 text-safe" />
                <div className="mt-3 leading-snug text-white/80">{x.l}</div>
              </div>
            ))}
          </div>
        </motion.div>
        <div className="relative">
          <div className="absolute bottom-6 left-[27px] top-6 w-px bg-gradient-to-b from-danger/60 via-wait/50 to-safe/70" />
          <div className="space-y-5">
            {story.map((s, i) => (
              <motion.div key={i} {...fade} transition={{ ...fade.transition, delay: i * 0.05 }} className="relative flex gap-5">
                <div className={`relative z-10 grid size-14 shrink-0 place-items-center rounded-2xl ring-1 backdrop-blur ${toneRing[s.tone]}`}>
                  <s.icon className="size-6" />
                </div>
                <div className="glass flex-1 rounded-2xl p-5">
                  <div className="font-mono text-xs text-white/40">{s.t}</div>
                  <div className="mt-1 text-lg font-medium">{s.title}</div>
                  <div className="mt-1 text-sm leading-relaxed text-muted-foreground">{s.body}</div>
                </div>
              </motion.div>
            ))}
          </div>
        </div>
      </div>
    </section>
  );
}

const exits = [
  { n: "1", t: "Instant", d: "A transfer you signed, within your rolling 24h dollar limit." },
  { n: "2", t: "Queued", d: "A transfer you created, after its 24-72h wait, unless vetoed. A guardian may release it early, unchanged." },
  { n: "3", t: "Scheduled", d: "Rent or school fees you set up through the delayed, vetoable path." },
  { n: "4", t: "Rescue", d: "Started by a guardian, paying only to your committed vault." },
  { n: "5", t: "Inheritance", d: "After 180 days of silence plus a 30-day veto window, only to your committed heir." },
];

function Security() {
  return (
    <section id="security" className="relative mx-auto max-w-6xl px-5 py-24">
      <div className="grid gap-12 md:grid-cols-2">
        <motion.div {...fade}>
          <div className="text-sm uppercase tracking-[0.2em] text-safe">The one promise</div>
          <h2 className="mt-3 font-display text-4xl md:text-5xl">Money can leave in exactly five ways. There is no sixth.</h2>
          <p className="mt-5 leading-relaxed text-muted-foreground">
            Every destination is chosen by the owner: signed directly, or committed in advance through a delayed path a guardian can veto. A guardian can block,
            delay, rescue or release, but never pick a destination or an amount. Property tests try random action sequences to break this.
          </p>
          <div className="mt-8 space-y-3 text-sm">
            {[
              { icon: KeyRound, t: "Guardian and recovery keys are ML-DSA-65", d: "Post-quantum signatures, verified on-chain by Protocol 30's host function. Guardians veto, freeze, rescue and co-sign upgrades; the offline recovery key only helps open the vault. Your passkey (P-256) and Stellar's own transaction signatures (Ed25519) are not post-quantum." },
              { icon: Clock, t: "Tighten instantly, loosen slowly", d: "Lowering limits or freezing has no waiting period: it holds as soon as Stellar confirms it, in seconds. Anything that weakens protection waits 24h-7d and can be vetoed." },
              { icon: Eye, t: "No spending keys on our servers", d: "Fees are sponsored, so nobody needs XLM. The relayer holds no user keys; the worst it can do is refuse to help. Chat /freeze and auto-freeze are opt-in and get a freeze-only key, which can't move money." },
            ].map((x) => (
              <div key={x.t} className="flex gap-4 rounded-2xl p-3 hover:bg-white/[0.03]">
                <x.icon className="mt-0.5 size-5 shrink-0 text-safe" />
                <div>
                  <div className="font-medium">{x.t}</div>
                  <div className="text-muted-foreground">{x.d}</div>
                </div>
              </div>
            ))}
          </div>
        </motion.div>
        <motion.div {...fade} transition={{ ...fade.transition, delay: 0.1 }} className="glass rounded-3xl p-3">
          {exits.map((e, i) => (
            <motion.div
              key={e.n}
              initial={{ opacity: 0, x: 20 }}
              whileInView={{ opacity: 1, x: 0 }}
              viewport={{ once: true }}
              transition={{ delay: 0.15 + i * 0.08 }}
              className="flex items-start gap-4 rounded-2xl p-4 hover:bg-white/[0.04]"
            >
              <div className="grid size-9 shrink-0 place-items-center rounded-xl bg-safe/10 font-mono text-sm text-safe ring-1 ring-safe/25">{e.n}</div>
              <div>
                <div className="font-medium">{e.t}</div>
                <div className="text-sm text-muted-foreground">{e.d}</div>
              </div>
            </motion.div>
          ))}
          <div className="m-2 mt-1 flex items-center gap-2 rounded-2xl border border-dashed border-danger/30 p-4 text-sm text-danger/90">
            <ShieldAlert className="size-4" /> Anything else is rejected by the account's default-deny <code className="font-mono">__check_auth</code>.
          </div>
        </motion.div>
      </div>
    </section>
  );
}

interface Stats {
  accounts: number;
  queued: number;
  vetoed: number;
  rescued: number;
  frozen: number;
  usdHeldForReview: number;
  medianVetoSeconds: number | null;
}

function Live() {
  const [cfg, setCfg] = useState<Config | null>(null);
  const [stats, setStats] = useState<Stats | null>(null);
  useEffect(() => {
    fetch(`${API}/config`).then((r) => r.json()).then(setCfg).catch(() => {});
    fetch(`${API}/stats`).then((r) => r.json()).then(setStats).catch(() => {});
  }, []);
  const ids = cfg
    ? [
        { l: "Factory (no admin power)", v: cfg.factory },
        { l: "Mum's Lifeboat (recorded demo)", v: demoRun.account },
        { l: "Decoy wallet (recorded demo)", v: demoRun.decoy },
        { l: "Vault (recorded demo)", v: demoRun.vault },
        { l: "Price guard (Reflector + RedStone)", v: cfg.priceGuard },
      ]
    : [];
  return (
    <section id="live" className="relative mx-auto max-w-6xl px-5 py-24">
      <motion.div {...fade} className="glass relative overflow-hidden rounded-[32px] p-8 md:p-12">
        <Glow className="-right-20 -top-20 h-72 w-72 bg-[oklch(0.84_0.13_188/0.15)]" />
        <div className="grid gap-10 md:grid-cols-[1fr_1.2fr]">
          <div>
            <div className="text-sm uppercase tracking-[0.2em] text-safe">Check it in 2 minutes</div>
            <h2 className="mt-3 font-display text-4xl">Real contracts. Real transactions.</h2>
            <p className="mt-4 text-muted-foreground">
              Everything runs on Stellar testnet. Every scene of the demo is replayed end to end by a script, and{" "}
              <Link to="/proof" className="text-safe underline underline-offset-4">the proof page</Link> re-checks the 25 demo claims from your browser against the chain and GitHub.
            </p>
            <div className="mt-6 rounded-2xl bg-black/30 p-4 font-mono text-sm">
              <div className="text-white/40"># one command replays every scene</div>
              <div><span className="text-safe">$</span> bun run demo:e2e</div>
              <div className="mt-2 text-white/40"># check 25 claims against testnet + GitHub</div>
              <div><span className="text-safe">$</span> bun run proof</div>
            </div>
            {stats && (
              <div className="mt-6 grid grid-cols-3 gap-3">
                {[
                  { l: "Lifeboats", v: stats.accounts },
                  { l: "Transfers held", v: stats.queued },
                  { l: "Vetoed", v: stats.vetoed },
                ].map((s) => (
                  <div key={s.l} className="rounded-2xl bg-white/[0.04] p-4">
                    <div className="font-display text-3xl tabular">{s.v}</div>
                    <div className="text-xs text-muted-foreground">{s.l}</div>
                  </div>
                ))}
                <div className="col-span-3 text-xs text-muted-foreground">Testnet numbers from the indexer, last 7 days.</div>
              </div>
            )}
          </div>
          <div className="space-y-2">
            {ids.map((x) => (
              <a key={x.l} href={contractLink(x.v)} target="_blank" rel="noreferrer" className="group flex items-center justify-between rounded-2xl bg-white/[0.03] px-4 py-3 hover:bg-white/[0.07]">
                <span className="text-sm text-white/80">{x.l}</span>
                <span className="flex items-center gap-2 font-mono text-xs text-muted-foreground group-hover:text-safe">
                  {short(x.v, 6)} <ExternalLink className="size-3" />
                </span>
              </a>
            ))}
            {!cfg && <div className="rounded-2xl bg-white/[0.03] p-6 text-sm text-muted-foreground">Contract IDs load from the backend. See the README if it is offline.</div>}
          </div>
        </div>
      </motion.div>
    </section>
  );
}

function SDK() {
  return (
    <section className="relative mx-auto max-w-6xl px-5 py-24">
      <div className="grid items-center gap-10 md:grid-cols-2">
        <motion.div {...fade}>
          <div className="text-sm uppercase tracking-[0.2em] text-wait">For wallets</div>
          <h2 className="mt-3 font-display text-4xl md:text-5xl">Protected mode for any Stellar wallet.</h2>
          <p className="mt-5 leading-relaxed text-muted-foreground">
            Lifeboat isn't one more wallet app. It's an upgrade wallets can add: <code className="font-mono text-foreground">@lifeboat/sdk</code> builds the auth
            entries, signs with a passkey, builds guardian payloads byte-for-byte like the contract, and tells you before sending whether a transfer goes instantly or waits.
          </p>
        </motion.div>
        <motion.pre tabIndex={0} aria-label="Code sample: using the Lifeboat SDK" {...fade} transition={{ ...fade.transition, delay: 0.1 }} className="glass overflow-x-auto rounded-3xl p-6 font-mono text-[13px] leading-relaxed">
          <code>
            <span className="text-white/40">{"// Will this go now, or wait for the guardian?"}</span>
            {"\n"}<span className="text-safe">const</span> acct = <span className="text-safe">new</span> LifeboatClient(chain, id, relay);
            {"\n"}<span className="text-safe">const</span> {"{ instant, reason }"} = <span className="text-safe">await</span> acct.simulateTransfer(owner, usdc, to, amt);
            {"\n\n"}<span className="text-safe">if</span> (instant) <span className="text-safe">await</span> acct.transfer(owner, usdc, to, amt);
            {"\n"}<span className="text-safe">else</span> <span className="text-safe">await</span> acct.queue(owner, usdc, to, amt);{" "}
            <span className="text-white/40">{"// waits 24h"}</span>
            {"\n\n"}<span className="text-white/40">{"// Guardian side (ML-DSA-65):"}</span>
            {"\n"}<span className="text-safe">await</span> acct.veto(guardianKey, id);
            {"\n"}<span className="text-safe">await</span> acct.rescue(guardianKey, [usdc]); <span className="text-white/40">{"// only to the vault"}</span>
          </code>
        </motion.pre>
      </div>
    </section>
  );
}

function CTA() {
  return (
    <section className="relative overflow-hidden py-28">
      <div className="relative mx-auto max-w-3xl px-5 text-center">
        <motion.div {...fade}>
          <Logo className="mx-auto size-14" animate />
          <h2 className="mt-6 font-display text-5xl md:text-6xl">A guardian can never choose where your money goes.</h2>
          <p className="mx-auto mt-5 max-w-xl text-muted-foreground">
            Try the whole story in two minutes: create a passkey, become your own guardian, get robbed, and watch the undo window work.
          </p>
          <Link to="/app" className={cn(buttonVariants(), "mt-9 h-12 rounded-2xl px-7 text-base")}>
              Start practice mode <ArrowRight data-icon="inline-end" />
            </Link>
          <div className="mt-4 text-xs text-muted-foreground">Testnet only. Fake money, real contracts.</div>
        </motion.div>
      </div>
      <Waves />
    </section>
  );
}

function Footer() {
  return (
    <footer className="relative border-t border-white/5">
      <div className="mx-auto grid max-w-6xl gap-8 px-5 py-12 text-sm text-muted-foreground md:grid-cols-[1.2fr_1fr_1fr]">
        <div>
          <Wordmark className="text-foreground" />
          <p className="mt-4 max-w-sm">
            Honest limits: Stellar transaction signatures are still Ed25519, so this doesn't make Stellar post-quantum. Queued transfers are visible on-chain.
            Duress mode protects funds, not people.
          </p>
        </div>
        <div className="space-y-2">
          <div className="text-foreground">Built on</div>
          <div className="flex items-center gap-2"><Landmark className="size-4" /> Stellar Protocol 30 (ML-DSA host functions)</div>
          <div className="flex items-center gap-2"><BadgeCheck className="size-4" /> OpenZeppelin WebAuthn verifier</div>
          <div className="flex items-center gap-2"><Banknote className="size-4" /> Reflector and RedStone oracles</div>
        </div>
        <div className="space-y-2">
          <div className="text-foreground">Credits</div>
          <div>ML-DSA signature format shared with Starseal, Perch and nido.</div>
          <a href={GITHUB} className="flex min-h-11 items-center gap-2 hover:text-foreground" target="_blank" rel="noreferrer">
            <Github className="size-4" /> Source on GitHub
          </a>
        </div>
      </div>
    </footer>
  );
}

export default function Landing() {
  return (
    <div className="ocean-bg grain min-h-screen overflow-x-hidden">
      <Nav />
      <Hero />
      <Promises />
      <Story />
      <Security />
      <Live />
      <SDK />
      <CTA />
      <Footer />
    </div>
  );
}
