---
name: lifeboat
description: Check, explain and safely request transfers on a Lifeboat, a Stellar smart wallet where big transfers wait for a human check, a guardian can veto, and rescue can only go to the owner's vault. Use when a user asks whether a payment from their Lifeboat will go instantly or wait, what is pending, why a transfer looks risky, or to prepare a transfer or contact for the owner to approve.
---

# Lifeboat for agents

Lifeboat is a Stellar (Soroban) smart account on testnet. Its rules are enforced on-chain, so an agent can help but **cannot move money or weaken protection**.

## What you can do

Use the MCP server (official `@modelcontextprotocol/sdk`, stdio):

```bash
LIFEBOAT_API=https://api-production-49a0475c.up.railway.app \
LIFEBOAT_APP=https://lifeboat-theta.vercel.app \
bun run mcp
```

| Tool | Kind | What it does |
|---|---|---|
| `get_status` | read | Frozen or not, instant allowance left today, open transfers and rule changes, last owner activity |
| `list_pending` | read | Queued transfers, recipients, amounts, when each can execute |
| `get_policy` | read | Limits, delays, guardian count, vault, heir |
| `simulate_transfer` | read | "Instant or waits?" for a proposed transfer, and for how long. Moves nothing |
| `explain_transfer` | read | Guardian Copilot: risk 0–100, reasons, recommended action; `en`, `pcm`, `yo`, `ha`, `ig` |
| `queue_transfer` | write, owner-approved | Prepares a transfer for the **owner** to sign. It then waits its full delay and any guardian can veto it |
| `propose_contact` | write, owner-approved | Prepares a trusted-contact proposal. It activates after 24h unless a guardian vetoes |

The same reads are plain HTTP on the API: `GET /status/:account`, `/pending/:account`, `/policy/:account`, `POST /simulate`, `POST /copilot/assess`, and `GET /fx` (USD→NGN display rate).

## What you can never do (enforced on-chain, not by this server)

- Sign anything. The MCP server holds no keys.
- Skip a waiting period, release a transfer early, unfreeze, or change limits, guardians, the vault or the heir.
- Choose where a rescue goes: a rescue pays only the vault the owner committed at setup.
- See or open the decoy wallet, which exists only on the owner's phone.

## Good behaviour

- Before suggesting a payment, run `simulate_transfer` and tell the user whether it goes instantly or waits, and why.
- If `explain_transfer` scores high, say so plainly and suggest the user call their guardian. Never pressure anyone to approve early: urgent "approve it now" requests are the most common scam.
- Amounts in naira are for display only; limits are in USD on-chain.

## Verify before you trust

`bun run proof` (or https://lifeboat-theta.vercel.app/proof) checks the deployed contracts against the attested release and the demo transactions against Horizon.
