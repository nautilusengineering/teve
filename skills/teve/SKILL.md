---
name: teve
description: Build and run filesystem-first durable AI agents with teve on Temporal and the Vercel AI SDK.
---

# Building agents with teve

Use this skill when building or operating an application that depends on `teve`.

## Project layout

An agent is a folder on disk under `agent/` (single-agent project) or `agents/<name>/` (multi-agent project):

```text
agent/
  agent.ts          # defineAgent({ model, harness?, maxSteps?, compaction?, ... })
  instructions.md   # system prompt (or instructions.ts with defineInstructions)
  tools/            # one file per tool (filename = tool name)
  skills/           # <name>.md, <name>.ts, or <name>/ directories
  channels/         # HTTP, Chat SDK (Slack/etc.), A2A, or custom defineChannel() routes
  connections/      # MCP connections
  schedules/        # fixed cron or dynamic schedules
  sandbox.ts        # optional sandbox (Vercel Sandbox, Docker, Boat, just-bash)
  memory.ts         # optional memory slots
  subagents/        # optional managed subagent directories
```

Names are derived from filenames — do not duplicate `name` fields inside definitions.

## Required `@temporalio/ai-sdk` patch

`createTeveWorker` verifies at startup that `@temporalio/ai-sdk@1.24.0` is patched (for real `AbortSignal` forwarding, reasoning metadata preservation, and 2-second heartbeats). In a pnpm project:

1. Copy `node_modules/teve/patches/@temporalio__ai-sdk@1.24.0.patch` into `patches/`.
2. Add to `pnpm-workspace.yaml`:
   ```yaml
   patchedDependencies:
     '@temporalio/ai-sdk@1.24.0': patches/@temporalio__ai-sdk@1.24.0.patch
   ```
3. Run `pnpm install`.

## Local development & production

- `teve dev` — starts a local Temporal dev server (if needed), live-reloading worker, channel server, and browser chat UI.
- `teve start` — runs the worker and channel server against the configured Temporal cluster (`TEMPORAL_ADDRESS`, `TEMPORAL_NAMESPACE`).
- `teve chat` — terminal chat client against a running session.
- `createTeveWorker` / `createChannelHandler` (from `teve/worker`) and `sendMessage` / `submitMessage` / `answerQuestion` (from `teve/client`) embed `teve` inside an existing Node.js service.

## Key authoring rules

- **Channels:** use `defineChannel` from `teve/channels`. Always enforce authentication and body size limits on webhook routes before calling `from(address).send(...)` or emitting events.
- **Auth & identity:** pass verified `SessionAuthContext` (`authenticator`, `principalType`, `principalId`, `issuer`, `subject`, `attributes`) from your channel or server; never trust unverified caller headers.
- **Rollout safety:** deploy Temporal workers with updated workflow definitions before routing traffic to new workflow types or Updates.
