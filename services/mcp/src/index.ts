#!/usr/bin/env bun
/**
 * Lifeboat MCP server (stdio).
 *
 *   LIFEBOAT_API=https://… LIFEBOAT_APP=https://… bun run services/mcp/src/index.ts
 *
 * Read tools plus two write tools that only prepare owner-approval links.
 * It holds no keys, so no tool can move money or bypass the policy.
 */
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { createServer } from "./server.ts";

const server = createServer({
  api: (process.env.LIFEBOAT_API ?? "http://localhost:8787").replace(/\/$/, ""),
  appUrl: process.env.LIFEBOAT_APP ?? "https://lifeboat-theta.vercel.app",
});
await server.connect(new StdioServerTransport());
