/** Backend location and public config. Kept free of the Stellar SDK so the landing page stays light. */
export const API = (import.meta.env.VITE_API_URL as string | undefined)?.replace(/\/$/, "") ?? "http://localhost:8787";

export interface Config {
  network: string;
  rpcUrl: string;
  passphrase: string;
  relayer: string;
  factory: string;
  vault: string;
  priceGuard: string;
  assets: { XLM: string; USDC: string };
  demo: { account: string; decoy: string };
  people?: Record<string, string>;
  radar: string | null;
  telegramBot: string | null;
}

