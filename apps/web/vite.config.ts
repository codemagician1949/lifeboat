import path from "node:path";
import react from "@vitejs/plugin-react";
import tailwindcss from "@tailwindcss/vite";
import { defineConfig, loadEnv, type Plugin } from "vite";

/**
 * Every server the page is allowed to talk to. The browser refuses any other
 * fetch, XHR, WebSocket or beacon (Content-Security-Policy connect-src), so a
 * key typed into "Move in" has nowhere else to go. web:e2e fails if the page
 * tries to reach a server that isn't listed here.
 */
export function connectHosts(apiUrl: string, anchorDomain: string): string[] {
  return [
    new URL(apiUrl).origin, // Lifeboat API (relayer, indexer, alerts, Copilot)
    "https://soroban-testnet.stellar.org", // Stellar testnet RPC
    "https://horizon-testnet.stellar.org", // Stellar testnet Horizon
    "https://friendbot.stellar.org", // testnet faucet
    `https://${anchorDomain}`, // SEP-45 / SEP-24 test anchor
    "https://api.github.com", // /proof checks the repo
    "https://iris-api-sandbox.circle.com", // CCTP attestations (testnet)
    "https://sepolia.base.org", // Base Sepolia RPC
    "https://ethereum-sepolia-rpc.publicnode.com", // Ethereum Sepolia RPC
    "https://snark-artifacts.pse.dev", // Semaphore proving files (anonymous scam reports)
  ];
}

export function contentSecurityPolicy(apiUrl: string, anchorDomain: string): string {
  return [
    "default-src 'self'",
    `connect-src 'self' ${connectHosts(apiUrl, anchorDomain).join(" ")}`,
    // No third-party scripts. WebAssembly is needed for the ZK prover and ML-DSA.
    "script-src 'self' 'wasm-unsafe-eval'",
    "worker-src 'self' blob:",
    "style-src 'self' 'unsafe-inline'", // animation libraries set inline styles
    "img-src 'self' data: blob:",
    "font-src 'self'",
    "manifest-src 'self'",
    "object-src 'none'",
    "base-uri 'self'",
    "form-action 'self'",
  ].join("; ");
}

/** Adds the policy to index.html in production builds (dev keeps Vite's inline HMR scripts working). */
function csp(apiUrl: string, anchorDomain: string): Plugin {
  return {
    name: "lifeboat-csp",
    apply: "build",
    // Right after <meta charset>, before any script or stylesheet.
    transformIndexHtml(html) {
      const charset = '<meta charset="UTF-8" />';
      if (!html.includes(charset)) throw new Error("lifeboat-csp: index.html must have <meta charset=\"UTF-8\" />");
      const policy = contentSecurityPolicy(apiUrl, anchorDomain).replaceAll("'", "&#39;");
      return html.replace(charset, `${charset}\n    <meta http-equiv="Content-Security-Policy" content="${policy}" />`);
    },
  };
}

export default defineConfig(({ mode }) => {
  const env = loadEnv(mode, process.cwd(), "VITE_");
  const api = (process.env.VITE_API_URL ?? env.VITE_API_URL ?? "http://localhost:8787").replace(/\/$/, "");
  const anchor = process.env.VITE_ANCHOR_DOMAIN ?? env.VITE_ANCHOR_DOMAIN ?? "testanchor.stellar.org";
  return {
    plugins: [react(), tailwindcss(), csp(api, anchor)],
    resolve: {
      alias: {
        "@": path.resolve(import.meta.dirname, "./src"),
        buffer: "buffer/",
      },
    },
    define: { global: "globalThis" },
    build: { target: "es2022", chunkSizeWarningLimit: 2500 },
  };
});
