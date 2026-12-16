import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { z } from "zod";
import { LifeboatTools, type ToolsOptions } from "./tools.ts";

const text = (v: unknown) => ({
  content: [{ type: "text" as const, text: JSON.stringify(v, (_, x) => (typeof x === "bigint" ? x.toString() : x), 2) }],
});
const safe = async (fn: () => Promise<unknown>) => {
  try {
    return text(await fn());
  } catch (e) {
    return { ...text({ error: (e as Error).message }), isError: true };
  }
};

const account = z.string().describe("The Lifeboat account (contract address, C…)");
const RO = { readOnlyHint: true, destructiveHint: false, openWorldHint: true } as const;

export function createServer(o: ToolsOptions) {
  const t = new LifeboatTools(o);
  const server = new McpServer({ name: "lifeboat", version: "0.1.0" });
  // A plain signature: the SDK's generic one makes tsc recurse too deep on zod shapes. Inputs are still validated by zod at runtime.
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  type Args = any;
  const s = {
    registerTool: (name: string, cfg: Record<string, unknown>, cb: (a: Args) => Promise<unknown>) =>
      (server.registerTool as unknown as (n: string, c: Record<string, unknown>, f: (a: Args) => Promise<unknown>) => void)(name, cfg, cb),
  };

  s.registerTool("get_status", { title: "Account status", description: "Frozen or not, instant allowance left today, open transfers and rule changes, last owner activity.", inputSchema: { account }, annotations: RO }, ({ account }) =>
    safe(() => t.getStatus(account)),
  );
  s.registerTool("list_pending", { title: "Waiting transfers", description: "Queued transfers still waiting, with amounts, recipients and when each can execute.", inputSchema: { account }, annotations: RO }, ({ account }) =>
    safe(() => t.listPending(account)),
  );
  s.registerTool("get_policy", { title: "Protection rules", description: "The account's limits and delays, guardian count, vault and heir.", inputSchema: { account }, annotations: RO }, ({ account }) =>
    safe(() => t.getPolicy(account)),
  );
  s.registerTool(
    "simulate_transfer",
    {
      title: "Instant or waits?",
      description: "Predicts whether a transfer would go instantly or be queued (and for how long). Moves nothing.",
      inputSchema: {
        account,
        to: z.string().describe("Destination (G…, C… or M…)"),
        usd: z.number().positive().optional().describe("Amount in US dollars"),
        amount: z.string().optional().describe("Amount in token units (7 decimals), instead of usd"),
        asset: z.string().optional().describe("XLM (default), USDC, or a token contract id"),
      },
      annotations: RO,
    },
    ({ account, to, usd, amount, asset }) => safe(() => t.simulateTransfer(account, to, usd, amount, asset)),
  );
  s.registerTool(
    "explain_transfer",
    {
      title: "Guardian Copilot",
      description: "Risk score (0-100), reasons and recommended action for a queued transfer, in English, Pidgin (pcm), Yoruba (yo), Hausa (ha) or Igbo (ig).",
      inputSchema: { account, transfer_id: z.number().int().nonnegative(), lang: z.enum(["en", "pcm", "yo", "ha", "ig"]).optional() },
      annotations: RO,
    },
    ({ account, transfer_id, lang }) => safe(() => t.explainTransfer(account, transfer_id, lang)),
  );
  s.registerTool(
    "queue_transfer",
    {
      title: "Request a queued transfer",
      description:
        "Prepares a transfer for the OWNER to approve with their passkey. Holds no keys and signs nothing; returns an approval link. Once approved it is queued (waits, guardians can veto), never instant.",
      inputSchema: { account, to: z.string().describe("Destination (G…, C… or M…)"), usd: z.number().positive().describe("Amount in US dollars, paid in XLM") },
      annotations: { readOnlyHint: true, destructiveHint: false, openWorldHint: true },
    },
    ({ account, to, usd }) => safe(() => t.queueTransfer(account, to, usd)),
  );
  s.registerTool(
    "propose_contact",
    {
      title: "Request a new trusted contact",
      description: "Prepares a trusted-contact proposal for the OWNER to approve. Signs nothing; once approved it activates after 24h unless a guardian vetoes.",
      inputSchema: { account, contact: z.string().describe("The contact's address (G… or C…)") },
      annotations: { readOnlyHint: true, destructiveHint: false, openWorldHint: true },
    },
    ({ account, contact }) => safe(() => t.proposeContact(account, contact)),
  );
  return server;
}
