# Workflow tools, approvals, prompt caching, and pre-bundling

## Authored workflow tools (`defineWorkflowTool`)

Export a tool with `defineWorkflowTool` (from `@nautilusengineering/teve` or `@nautilusengineering/teve/tools`) when a single tool call needs to compute state, pause durably for human input via `ctx.ask()`, and act on the response.

```ts
import { defineWorkflowTool } from "@nautilusengineering/teve";

export default defineWorkflowTool({
  description: "Preview a price change, confirm with the user, and apply it.",
  inputSchema: {
    type: "object",
    properties: { sku: { type: "string" }, price: { type: "number" } },
    required: ["sku", "price"],
  },
  async execute(input, ctx) {
    const preview = await ctx.step("preview", () => computePreview(input));
    const answer = await ctx.ask({
      title: "Confirm price update",
      prompt: `Set ${preview.sku} to $${preview.price}?`,
      display: "confirmation",
      allowFreeform: false,
      options: [
        { id: "apply", label: "Apply", style: "primary" },
        { id: "cancel", label: "Cancel", style: "danger" },
      ],
    });
    if (answer.status !== "answered" || answer.optionId !== "apply") {
      return { applied: false, status: answer.status };
    }
    return await ctx.step("apply", () => applyPriceChange(preview));
  },
});
```

### Durable execution model

teve executes authored workflow tools through a replay journal persisted in Temporal workflow history:

- `ctx.step(name, fn)` runs `fn()` once and memoizes its JSON-serializable result in the call's journal. When the tool resumes after `ctx.ask()` or `ctx.sleep()`, prior `ctx.step()` calls replay their recorded output without re-running side effects. Wrap non-deterministic or side-effecting work before `ctx.ask()` in `ctx.step()`, and execute `ctx.step()` calls sequentially (not concurrently via `Promise.all`) so replay order stays deterministic.
- `ctx.ask(question, options?)` validates the question (`prompt`, optional `title`, `display: "confirmation" | "select" | "text"`, `allowFreeform`, `options`, `initialOptionId`), suspends the activity cleanly without holding a worker thread, and resumes with `{ status: "answered", optionId?, text? }`, `{ status: "cancelled" }`, or `{ status: "unavailable" }` (for scheduled/unattended runs). Suspension does not throw into user `try/catch` blocks.
- `ctx.sleep(duration)` pauses durably in Temporal workflow time and wakes early if a steering message arrives (`{ interrupted: true }`) or returns `{ waitedSeconds }`.
- Each `ctx.ask()` inside a tool call receives a distinct `interactionId` (`${callId}:ask:${index}`) with `subject: { callId }`. `interaction.settled` is emitted as soon as the user responds (or withdraws), before post-ask work runs, so multi-step wizards settle each prompt in order.
- Authored workflow tools compose with `approval`, `toModelOutput`, `ctx.getSandbox()`, `ctx.getToken()` / `ctx.requireAuth()`, `defineDynamic`, and delegated subagent forwarding. On the native harness they can set `deferred: true`.
- Each invocation is bounded to 64 journal entries, 64 KiB of carried journal state, and 1 MiB of cumulative journal bytes across resumptions. The entry limit is checked before `ctx.ask()` or `ctx.sleep()` suspends.
- Roll out updated workflow workers before deploying agents that adopt `defineWorkflowTool`; an old workflow worker invoking a workflow tool without journal state fails fast with `WorkflowToolUnsupported`.

## Tool activity labels

`label.start` provides `call.requested.capability.label` before the tool starts.
The approval activity projects it from validated input for gated calls. Other
labeled calls use a local activity with a one-second deadline and no retries.
The workflow has the resolved tool offering at that point, including deferred
and program calls. Model streaming sees provider calls before that resolution
and does not see calls made from inside programs.

Label callbacks should be synchronous and side-effect free. If projection fails
or produces no label, the call can proceed. Progress and completion callbacks
run with the tool, where they can filter credentials obtained during execution.

## Configurable and indefinite approval expiry

Approvals default to a 24-hour expiry (`APPROVAL_TIMEOUT_MS`). Override the expiry at the agent or tool level:

- `defineAgent({ model, approvalTimeout })`: set a positive Temporal `Duration` (such as `"48 hours"` or `"30 minutes"`) or `null` to wait indefinitely without expiring.
- `approval: { request, prompt?, response?, timeout? }` on a tool: overrides the agent's `approvalTimeout` for that tool (positive `Duration` or `null`).

When an approval has no expiry (`null`), `PendingInteraction.expiresAt` is omitted and no Temporal expiry timer is scheduled. Because the approval waits inside the active turn, `sessionTimeout` and Continue-As-New do not fire until the approval settles, is withdrawn by a newer message, or is cancelled. Delegated child relays pause the parent's task call deadline until the interaction settles.

## Split cached system prompts, user instructions, and `ephemeralContext`

Anthropic allows at most four cache breakpoints per request. teve uses one on the last tool, one on the stable system prefix, and up to two on conversation messages.

### Split system prompt blocks

- Mark volatile system instructions with `cache: false` in `defineInstructions({ content, cache: false })`. teve places cached system instructions (plus skill/connection/tool indexes) in `system[0]` with the cache breakpoint and moves all `cache: false` blocks (along with dynamic task instructions) into an unmarked `system[1]` block after cached blocks regardless of filename order.
- On AI Gateway Anthropic auto-caching, teve emits the split system messages unmarked so the gateway anchors caching on `system[0]`. On non-Anthropic providers, blocks are joined into a single system message.
- Custom `AgentRegistry` subclasses can also populate `manifest.systemBlocks = [cachedBase, volatileTail]` directly.

### Conversation-level `role: "user"` instructions

`defineInstructions({ content, role: "user" })` (static or dynamic) emits instructions as user messages instead of mutating the system prompt. teve tracks the last announced content per instruction key (carried across Continue-As-New and pruned on clear or compaction): unchanged instructions are not re-emitted, preserving prompt cache prefixes across turns, while changed values append cleanly before the turn's user message.

### HTTP client context

An eve client can send page state with `agent.send(message, { clientContext: { route: "/orders" } })` or `agent.respond(answers, { clientContext: "Viewing order 7" })`. A string, an array of non-empty strings or a JSON object becomes user-role context for the turn. Objects become one JSON string. The HTTP channel labels client entries with `Client context:`. These messages stay out of conversation history. They still reach the model and Temporal history, so omit secrets.

Only message requests run `onMessage`. It can replace the context using trusted server data, drop it with `[]`, or omit the field to keep the request value. Derive authorization from the verified caller. A page or integration selection from a browser never grants permission.

```ts
import { defaultEveAuth, eveChannel } from "@nautilusengineering/teve/channels/eve";

export default eveChannel({
  auth: verifyRequest,
  async onMessage(ctx, message) {
    const auth = defaultEveAuth(ctx);
    const page = await allowedPage(auth, ctx.eve.clientContext);
    return { auth, clientContext: page ? { page } : [] };
  },
});
```

The channel still accepts `ephemeralContext` as an unlabeled list for existing callers. Supply only one field. Both forms use the same entry and byte limits after formatting. HTTP answers add context only to the resumed turn. Deploy workers before serving the updated HTTP channel.

### Per-turn `ephemeralContext`

Pass `ephemeralContext: string[]` (up to 32 entries and 64 KiB total) to `sendMessage`, `submitMessage`, channel `send`, or the Eve HTTP channel (`POST /eve/v1/session` and `POST /eve/v1/session/:sessionId`). On the native harness, ephemeral context is sent to the model for that turn's steps only (like recalled memory) and is never written to persisted session `messages` or returned by `getMessages`. On the Claude Code harness, ephemeral context is sent inside the turn prompt and therefore enters the Claude Code transcript.

## Deferred authored tools and dynamic `modelOptions`

### `deferred: true` on authored tools

Set `deferred: true` on `defineTool(...)` (static or `defineDynamic`) to keep the tool's schema out of the model's immediate tool list and expose it behind `teve__search` and `teve__tool`:

```ts
import { defineTool } from "@nautilusengineering/teve";

export default defineTool({
  description: "Restart a backend service by name.",
  deferred: true,
  inputSchema: { type: "object", properties: { service: { type: "string" } }, required: ["service"] },
  execute: async ({ service }) => restartService(service),
});
```

- Deferred tools named `<namespace>__<tool>` are grouped by `<namespace>__` in the system prompt's `## More tools` index; unprefixed deferred tools are searchable by keyword.
- `toModelOutput` and `availableInSubagents: false` work on deferred authored tools.
- On the native harness, `defineWorkflowTool` can be deferred. Tool and agent approval policies see the target and its validated arguments. The session stream reports the target name and the tool’s result. The model keeps `teve__tool` in its history and receives any `toModelOutput` projection.
- Approval runs before execution. Use `ctx.ask()` inside the workflow when a person needs to review a computed preview. Put side effects inside idempotent `ctx.step()` calls. Deferred client tools, built-in workflow tools, sandbox tools and code-mode programs remain unsupported.
- If the model calls a known deferred authored tool or schedule operation by its exact name, the native harness can recover it through the active `teve__tool` route. Catalog calls keep their existing input validation, caller scope, and approval rules. Lazy MCP entries, including connection sign-in, still use explicit catalog calls, and a schedule name in a connection's namespace cannot be repaired.
- Deploy all workers before enabling deferred approvals or workflow tools. Old histories without recorded targets retain their original dispatch path.

### Per-dynamic-model `modelOptions`

A dynamic `model` resolver in `defineAgent` can return either a model ID string or a `DynamicModelSelection` object (`{ model, modelOptions?: { providerOptions, promptCache }, reasoning, maxOutputTokens, modelContextWindowTokens }`) both with and without `dynamicDefinitions`.

## Workflow pre-bundler helper (`bundleTeveWorkflows`)

`@nautilusengineering/teve/worker` exports `bundleTeveWorkflows` (and `workflowBundlerOptions`) so production workers can pre-build Temporal workflow bundles at build time without copying webpack entry configuration for teve's workflow polyfills:

```ts
import { bundleTeveWorkflows, createTeveWorker } from "@nautilusengineering/teve/worker";

const workflowBundle = await bundleTeveWorkflows({
  outputPath: "dist/workflow-bundle.js",
});

const worker = await createTeveWorker({
  root: process.cwd(),
  connection,
  workflowBundle,
});
```

Omit `outputPath` to receive an in-memory `{ code: string }` bundle. Any custom `webpackConfigHook` runs before teve's polyfill entry hook so workflow sandbox polyfills always stay first.

## Active turn task summaries

`getTurnState(client, { agent, session })` reads status, principals, waits,
and working tasks through a Temporal Query. An absent session reports `idle`.
Working tasks report the task ID, tool name, and the public activity label
from the call that started the task, when one was provided.
