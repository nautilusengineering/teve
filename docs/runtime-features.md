# Runtime performance and compaction features

teve implements three runtime capabilities from `eve@1.16.0` on top of Temporal workflows and activities.

## Model credentials

Use `defineModel` from `@nautilusengineering/teve/models` to build a provider model with an app credential or the signed-in caller's credential. Put the definition in `agent.ts` or return it from a dynamic model selection.

```ts
import { createGateway } from "ai";
import { defineAgent } from "@nautilusengineering/teve";
import { defineModel } from "@nautilusengineering/teve/models";
import { accountAuth } from "./lib/account-auth";

export default defineAgent({
  model: defineModel({
    id: "anthropic/claude-sonnet-5",
    auth: accountAuth,
    authKey: "gateway-account",
    create: ({ token }) => createGateway({ apiKey: token })("anthropic/claude-sonnet-5"),
  }),
});
```

`auth` uses the same contract as a connection. A `getToken` strategy defaults to an app credential. Set `principalType: "user"` to resolve the credential of the verified turn caller. Interactive strategies use `defineInteractiveAuthorization` or a Vercel Connect connector. If the connector supplies the key, omit `authKey`. The key identifies the sign-in, whose name starts with `eve__model__`.

teve calls `getToken` before every model call. The provider's authorization strategy owns any cache and must scope cached credentials to the caller's issuer, user and tenant. A provider 401 evicts the credential through `auth.evict` when supplied and retries with a fresh one. If that call also returns 401, an interactive strategy asks for sign-in once in the turn.

Set `TEVE_PUBLIC_URL` to the address of the connection callback route. When the model needs sign-in, the existing callback completes it and the blocked model step resumes in the same turn. Clients can capture `sessionStreamOffset` when the turn pauses and use `streamTurn` after the callback. Decline, expiry and rejection of the newly authorized credential fail the turn. A message from another caller withdraws a pending sign-in and prevents a joined model call from using the original caller's user credential. Scheduled turns and background summaries cannot ask for sign-in.

Workers load authored model definitions with the agent. Use the same agent files and dependencies across the task queue. A sign-in can survive worker replacement, and the session continues as new at its next idle boundary. The default summary model uses the same credential strategy. An explicit `compaction.model` takes a model ID. The Claude Code harness uses its own credential configuration.

The code that reads and uses the token runs in a worker activity. Response parts stream as the provider sends them, with a short holdback when a delta ends in a known credential prefix. Provider transport metadata and error bodies stay inside the activity. Transient failures use the regular retry budget. Each retry reads the current credential and resets the streamed response. The workflow records the single 401 renewal and keeps a completed callback from being exchanged again.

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

## Stop reading a turn (`signal`)

`sendMessage`, `answerQuestion`, and `streamTurn` take a `signal` option. Pass it from a request that has a time limit:

```ts
for await (const output of sendMessage(client, {
	agent: "weather",
	session: "thread-42",
	text: "Weather in Paris?",
	deliveryId: "question-7",
	signal: AbortSignal.timeout(60_000),
})) {
	console.log(output);
}
```

- When the signal aborts, the iterator throws the signal's reason, as a read in eve's client does. It also throws while the turn has no output. `iterator.return()` waits for the next output.
- A signal that aborted before the send stops the message. An abort during the send can leave the message sent.
- The signal does not cancel a turn. To stop the turn, call `cancelTurn`.
- To read the turn later, call `streamTurn` with a saved offset and the message's `deliveryId`.

## Report progress from a tool (`yield`)

Write `execute` as an async generator to show each step of a long call while it runs:

```ts
import { defineTool } from "@nautilusengineering/teve/tools";
import { z } from "zod";
import { goLive, upload } from "../lib/site.js";

export default defineTool({
	description: "Publish the site.",
	inputSchema: z.object({ siteId: z.string() }),
	async *execute({ siteId }) {
		yield { step: "Uploading" };
		const build = await upload(siteId);
		yield { step: "Going live" };
		return await goLive(build);
	},
});
```

- Each yield is a `call.progress` event. In a chat, `callPreview(view, callId)?.output` from `@nautilusengineering/teve/events` is the latest one, until the call settles.
- The returned value is the tool's result. A tool that returns nothing settles with its last yield. The model reads only the result.
- teve sends the first update at once, then the latest one each second. It skips a repeated update, and an update over 16 KiB with a warning in the worker's log. An update that was not sent does not fail the call.
- An update that is not JSON, or that contains a credential from `ctx.getToken`, fails the call.
- A cancel aborts `ctx.abortSignal`. Pass it to the work between yields, and clean up in `finally`.
- A code-mode program does not forward its tools' yields. It reports its own progress with `ctx.progress`.

## Take back a queued message (`withdrawMessage`)

A message that waits behind a running turn can be taken back until a turn starts with it:

```ts
import { submitMessage, withdrawMessage } from "@nautilusengineering/teve/client";

const ref = { agent: "weather", session: "thread-42" };
const { deliveryId } = await submitMessage(client, { ...ref, text: "And tomorrow?", turnPolicy: "queue" });
const { status } = await withdrawMessage(client, { ...ref, deliveryId });
```

- `"withdrawn"`: the message never runs, and a send that repeats its `deliveryId` does not queue it again. The session retains withdrawal receipts for 24 hours across worker restarts and workflow runs. If the live receipts reach 256 entries or 64 KiB, another withdrawal fails and the message stays queued.
- `"not_queued"`: a turn has the message, or the session does not know it. To stop that turn, call `cancelTurn`.
- To edit a queued message, withdraw it and send the new text once the status is `"withdrawn"`. The new message goes to the end of the queue.
- With `auth`, only the caller who sent the message can withdraw it. Without `auth`, teve trusts your server.
- A reader of the message ends with `turn.cancelled`. In eve's stream, the delivery settles as `ignored` with the reason `withdrawn`.
- Over HTTP, send `{ "deliveryId": "..." }` to `POST /eve/v1/session/:sessionId/withdraw`. `createTeveHttpClient` has `withdrawMessage(sessionId, deliveryId)`, and `useTeveAgent` has `withdrawMessage(deliveryId)`.
- Deploy the worker before the code that calls this. An earlier worker refuses the Update.

## Replace a saved client session

`SessionStore` and `useTeveAgent` can swap a store-owned session in place with `replaceSession(snapshot)`. Pass `{ resume: true }` to catch up from the saved event cursor. Replacement aborts local requests and reads while server turns continue. If the client rejects the snapshot during hydration or attachment, the current session stays usable.

An authenticated client can pass a non-empty `operationId` to retry initial HTTP session creation. Its verified identity, including issuer and tenant attributes, scopes the key. While the session is active, a retry returns the same session and delivery ID. Only the request that starts the session can supply its initial message. After retrying an idle create, send the first message to the returned session.

Once the execution ends, the same key can start a fresh execution at the same named session URL. Use a new key to keep the sessions at separate URLs. Anonymous clients can create sessions by omitting `operationId`. If you implement `sessions.create` for the Next.js handler, make registration with the same session ID and owner idempotent so concurrent starts and reuse after end can both succeed.

## Structured reply correction

Reply-tool turns keep up to two corrections in model history. Corrections use the normal tools and count toward `maxSteps`. A missing reply fails with `OUTPUT_SCHEMA_NOT_FULFILLED`.

## Session usage limits

```ts
export default defineAgent({
  model: "anthropic/claude-opus-5.5",
  limits: {
    sessionUsage: {
      limit: ({ window }) => window.inputTokens - window.cacheReadTokens >= 200_000,
      onExceed: "ask",
    },
  },
});
```

The callback receives two `TokenUsage` records. `total` is cumulative across
turns and Temporal runs. `window` starts at zero after each approved continuation.
Both include `inputTokens`, `outputTokens`, `cacheReadTokens`, and
`cacheWriteTokens`. When providers report charges, `costUsd` and
`marketCostUsd` are available. The callback runs as an activity once there is
usage in the window and must return a boolean. You can pass the function
directly, omit the setting for 40 million uncached input tokens per window, or
set it to `false` for an uncapped session.

The call that crosses a limit finishes. Before another call, the default
`"ask"` policy pauses the turn and gives the identified requester **Approve**
and **Stop**. Compatible messages from that requester wait behind the prompt
and join the same turn after approval. Stop cancels the turn, and the next
message can ask again. Use `onExceed: "fail"` to end the session with
`SESSION_USAGE_LIMIT_REACHED`. Sessions without a response transport, including
unattended schedules, also end with that error. Direct clients opt in with
`approvals: true` and verified `auth`. Identified Eve HTTP callers can also
respond. A push channel can ask if it handles interactions or pauses and
supplies verified requester and responder identities. With Chat SDK, pass
`auth` to `send` and configure `resolveInputAuth` to verify button clicks.
Anonymous sessions, channels without a prompt handler, unattended scheduled
runs, and delegated children without input proxying receive the terminal
failure. Clearing conversation context leaves the usage window intact.

Subagents inherit the root policy unless they set one. Child settlements add
their usage to the parent even when the model has yet to read the result. An
approval forwarded from a child resets only its own window. Declining a
forwarded budget prompt stops the parent turn and its delegated work.

The totals include reported model usage, automatic compaction, and prompt
cache warming. Claude Code reports tokens at the SDK turn boundary, so the
limit applies before the next SDK turn or handoff. Claude Code contributes
tokens without a dollar cost. Usage missing from provider reports, failed or
abandoned activity attempts, and delegated work whose usage never reaches
the parent are excluded.


Manual compaction checks the same budget after the current turn finishes. An
exhausted window settles the compact delivery as failed with
`session-usage-limit`. It leaves the conversation and window intact and
offers no continuation prompt. A successful summary adds its usage to the
window.
