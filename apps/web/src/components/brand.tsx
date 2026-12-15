import { motion } from "framer-motion";
import { cn } from "@/lib/utils";

export function Logo({ className, animate = false }: { className?: string; animate?: boolean }) {
  return (
    <motion.svg
      viewBox="0 0 64 64"
      className={cn("size-8", className)}
      animate={animate ? { rotate: [0, 8, -6, 0] } : undefined}
      transition={{ duration: 6, repeat: Infinity, ease: "easeInOut" }}
      aria-hidden
    >
      <defs>
        <linearGradient id="lb-g" x1="0" y1="0" x2="1" y2="1">
          <stop offset="0" stopColor="#9ff6ee" />
          <stop offset="1" stopColor="#2bb5c9" />
        </linearGradient>
      </defs>
      <circle cx="32" cy="32" r="22" fill="none" stroke="url(#lb-g)" strokeWidth="10" />
      <g stroke="#f5b24a" strokeWidth="10">
        <path d="M32 10v8M32 46v8M10 32h8M46 32h8" />
      </g>
    </motion.svg>
  );
}

export function Wordmark({ className }: { className?: string }) {
  return (
    <span className={cn("flex items-center gap-2", className)}>
      <Logo className="size-7" />
      <span className="font-display text-2xl tracking-tight">Lifeboat</span>
    </span>
  );
}

/** Slow layered waves along the bottom of a section. */
export function Waves({ className }: { className?: string }) {
  const layers = [
    { d: "M0 60 Q 150 20 300 60 T 600 60 T 900 60 T 1200 60 V 120 H 0 Z", o: 0.18, dur: 14 },
    { d: "M0 70 Q 150 40 300 70 T 600 70 T 900 70 T 1200 70 V 120 H 0 Z", o: 0.12, dur: 19 },
    { d: "M0 80 Q 150 55 300 80 T 600 80 T 900 80 T 1200 80 V 120 H 0 Z", o: 0.08, dur: 24 },
  ];
  return (
    <div className={cn("pointer-events-none absolute inset-x-0 bottom-0 h-40 overflow-hidden", className)}>
      {layers.map((l, i) => (
        <motion.svg
          key={i}
          viewBox="0 0 2400 120"
          preserveAspectRatio="none"
          className="absolute bottom-0 h-full w-[200%]"
          initial={{ x: 0 }}
          animate={{ x: ["0%", "-50%"] }}
          transition={{ duration: l.dur, repeat: Infinity, ease: "linear" }}
        >
          <path d={l.d} fill={`oklch(0.84 0.13 188 / ${l.o})`} />
          <path d={l.d} transform="translate(1200 0)" fill={`oklch(0.84 0.13 188 / ${l.o})`} />
        </motion.svg>
      ))}
    </div>
  );
}

export function Glow({ className }: { className?: string }) {
  return <div className={cn("pointer-events-none absolute rounded-full blur-3xl", className)} />;
}

export function Github({ className }: { className?: string }) {
  return (
    <svg viewBox="0 0 24 24" className={cn("size-4", className)} fill="currentColor" aria-hidden>
      <path d="M12 .5a11.5 11.5 0 0 0-3.64 22.41c.58.1.79-.25.79-.56v-2c-3.2.7-3.88-1.37-3.88-1.37-.53-1.33-1.28-1.69-1.28-1.69-1.05-.71.08-.7.08-.7 1.16.08 1.77 1.19 1.77 1.19 1.03 1.77 2.71 1.26 3.37.96.1-.75.4-1.26.73-1.55-2.55-.29-5.24-1.28-5.24-5.69 0-1.26.45-2.28 1.19-3.09-.12-.29-.52-1.46.11-3.05 0 0 .97-.31 3.18 1.18a11 11 0 0 1 5.79 0c2.2-1.49 3.17-1.18 3.17-1.18.63 1.59.23 2.76.11 3.05.74.81 1.19 1.83 1.19 3.09 0 4.42-2.69 5.39-5.26 5.68.41.36.78 1.06.78 2.14v3.17c0 .31.21.67.8.56A11.5 11.5 0 0 0 12 .5Z" />
    </svg>
  );
}
