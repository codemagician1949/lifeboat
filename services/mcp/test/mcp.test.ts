import { describe, expect, test } from "bun:test";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { createServer } from "../src/server.ts";

const ACCT = "C" + "A".repeat(55);
const TO = "G" + "B".repeat(55);
const calls: { path: string; body?: unknown }[] = [];

const fakeApi = (async (url: string, init?: RequestInit) => {
  const path = new URL(url).pathname;
  const body = init?.body ? JSON.parse(String(init.body)) : undefined;
  calls.push({ path, body });
  if (path === "/simulate")
    return Response.json(body.usd > 50 ? { outcome: "queued", delaySeconds: 86400, reason: "over", amountUsd: body.usd } : { outcome: "instant", reason: "within", amountUsd: body.usd });
  if (path.startsWith("/status/")) return Response.json({ frozen: false, instant_left: "500000000" });
  if (path.startsWith("/policy/")) return Response.json({ guardians: 2 });
  return Response.json({ error: "nope" }, { status: 404 });
}) as unknown as typeof fetch;

async function connect() {
  const server = createServer({ api: "http://api.test", appUrl: "https://app.test", fetch: fakeApi });
  const [a, b] = InMemoryTransport.createLinkedPair();
  const client = new Client({ name: "test", version: "1.0.0" });
  await Promise.all([server.connect(a), client.connect(b)]);
  return client;
}
const json = (r: Awaited<ReturnType<Client["callTool"]>>) => JSON.parse((r.content as { text: string }[])[0]!.text);

describe("Lifeboat MCP", () => {
  test("exposes exactly the read tools plus two request-only write tools", async () => {
    const c = await connect();
    const names = (await c.listTools()).tools.map((t) => t.name).sort();
    expect(names).toEqual(["explain_transfer", "get_policy", "get_status", "list_pending", "propose_contact", "queue_transfer", "simulate_transfer"]);
    // Nothing that sounds like it moves money or signs.
    expect(names.some((n) => /send|sign|veto|rescue|approve|freeze|execute/.test(n))).toBe(false);
  });

  test("simulate_transfer answers instant or waits", async () => {
    const c = await connect();
    expect(json(await c.callTool({ name: "simulate_transfer", arguments: { account: ACCT, to: TO, usd: 10 } })).outcome).toBe("instant");
    expect(json(await c.callTool({ name: "simulate_transfer", arguments: { account: ACCT, to: TO, usd: 500 } })).outcome).toBe("queued");
  });

  test("queue_transfer signs nothing and always asks for a queued approval", async () => {
    const c = await connect();
    calls.length = 0;
    const r = json(await c.callTool({ name: "queue_transfer", arguments: { account: ACCT, to: TO, usd: 10 } }));
    expect(r.signed).toBe(false);
    const u = new URL(r.approvalUrl);
    expect(u.origin).toBe("https://app.test");
    expect(u.searchParams.get("queue")).toBe("1"); // queued even though $10 would be instant
    expect(calls.map((x) => x.path)).toEqual(["/simulate"]); // no relay, no transaction
  });

  test("propose_contact returns an approval link only", async () => {
    const c = await connect();
    calls.length = 0;
    const r = json(await c.callTool({ name: "propose_contact", arguments: { account: ACCT, contact: TO } }));
    expect(r.signed).toBe(false);
    expect(new URL(r.approvalUrl).searchParams.get("contact")).toBe(TO);
    expect(calls).toEqual([]);
  });

  test("bad input is an error result, not a crash", async () => {
    const c = await connect();
    const r = await c.callTool({ name: "get_status", arguments: { account: "not-an-account" } });
    expect(r.isError).toBe(true);
  });
});
