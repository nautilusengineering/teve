# Runtime performance and compaction features

teve implements three runtime capabilities from `eve@1.16.0` on top of Temporal workflows and activities.

## MCP schema caching and connection pooling

MCP connections reuse warm transports and cached tool catalogs across turns and steps on the same worker:

- **Connection pool:** `McpClientPool` pools idle `McpConnectionClient` instances keyed by caller scope (`agentRevision`, `sessionId`, verified caller `auth`) and connection configuration fingerprint (name, URL, authorization summary, static/dynamic header summary, `forwardPrincipal`, `protocolVersionDiscovery`, and provided arguments). Idle clients are closed on `AgentRegistry.load()` and when `worker.run()` exits.
- **Schema catalog cache:** `TeveMcpToolCatalogCache` caches discovered `tools/list` metadata (up to 256 entries, 5-minute TTL, 10 seconds in `TEVE_DEV`), scoped by agent revision, connection URL, static headers, and caller principal/session.
- **Live refresh guarantees:** Explicit sign-in (`teve__tool({ name: "<connection>" })`) and approval-protected inspection or execution always refresh live `tools/list` metadata (`{ refresh: true }`) and bypass shared catalog cache writes via `hasConnectionApproval()`. Unapproved calls retry once with `{ refresh: true }` if a cached schema misses a tool or rejects arguments.

## Parallel dynamic capability resolution

- `connections/<name>.ts` may default-export `defineDynamic(...)` (imported from `@nautilusengineering/teve/connections` or `@nautilusengineering/teve`), returning a connection definition, a map of connections by name, or `null`.
- Dynamic instructions, skills, connections, and tools resolve concurrently in `Promise.allSettled`, preserving deterministic error ordering and connection-before-tool validation. Duplicate dynamic connection names are rejected.
- Deferred authored tool schemas, memory slot `provider.tools()` resolvers, and dynamic agent resolution overlap concurrently. `recallMemory` and `captureMemory` read memory slots directly from the fixed agent definition without re-running dynamic resolvers.

## Native compaction (`compaction.strategy`)

Configure `compaction.strategy` in `agent.ts`:

```ts
import { defineAgent } from "@nautilusengineering/teve";

export default defineAgent({
  model: "openai/gpt-5.4",
  compaction: {
    threshold: 0.9,
    strategy: "auto", // "auto" (default) | "native" | "text"
  },
});
```

- `"auto"` (default): uses provider-native compaction on supported Anthropic (Claude 4.6/5+) and OpenAI Responses / AI Gateway `openai/*` models when `compaction.model` is not set. On native compaction failure, teve falls back to text compaction while preserving an existing readable native compaction record (`keepRecord`) so prior context is not lost.
- `"native"`: requires a model that supports native compaction and fails if unsupported or if native compaction errors. Cannot be combined with `compaction.model`.
- `"text"`: always summarizes with text compaction (preserving an existing native compaction record if the current model can read it).
- Cross-provider model switches strip unreadable foreign native compaction records from outgoing requests and log a warning.
