# Boardroom2

A multi-agent orchestration platform. Agents are defined as database rows, connected into a workflow graph by conditional "orchestration lines", and every LLM turn, agent handover, and tool call is logged to a central ledger for audit and replay.

## Architecture

- **packages/database** (`@repo/database`) — Prisma 7 schema, generated client, and the single shared `prisma` instance. Import `prisma` from here; never instantiate `PrismaClient` elsewhere.
- **packages/core** (`@repo/core`) — the orchestration engine:
  - `MultiAgentOrchestrator` — runs LLM turns (config-driven from `AgentConfig`), validated agent hops, and logged tool executions.
  - `GodModeOrchestrator` — admin override: forced hops (no validation) and a kill switch for in-flight LLM calls.
  - `RuleEngine` / `LineManager` — evaluate `conditionRule` JSON on orchestration lines to route payloads to the next agent.
  - `AgentFactory` — hydrates an `AgentProfile` from the database by agent name.
  - `accumulateSessionHistory` — rebuilds a chat transcript from ledger events.
- **apps/server** (`@repo/server`) — Express Command Centre. Interface access is trusted; guardrails are enforced around agents, tools, and workflow rules.

## Database models

`AgentConfig` (per-agent model, temperature, max tokens, system prompt, allowed tools), `OrchestrationLine` (workflow edges with JSON condition rules), `CentralDataLedger` (every hop, generation, and tool call).

## Setup

```bash
# 1. Start Postgres
docker compose up -d

# 2. Configure environment
cp .env.example .env   # then edit values

# 3. Install and generate
npm install
npm run db:generate

# 4. Apply migrations and seed agents + workflow lines
npm run db:migrate
npm run db:seed

# 5. Run the Command Centre
npm run dev:server
```

## Conventions

- Hop payloads carry a `status` field (evaluated against line `conditionRule`) and optionally `userMessage` (picked up by session history reconstruction).
- The kill switch only works while the orchestrator and server share a process — the abort-signal registry is in-memory.
- `seed-database.ts` is idempotent: reruns update existing agents and lines by their unique names.
