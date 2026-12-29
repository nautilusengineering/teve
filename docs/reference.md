# Reference

## Project layout

teve reads the directory that you run it from.

| Layout | Agents |
| --- | --- |
| `agent/` | One agent, named after `name` in `package.json` without the npm scope. |
| `agents/<name>/agent/` | One agent per directory, named `<name>`. |
| `agents/<name>/` with an `agent.ts` or an `instructions.md` | The same, without the nested `agent/` directory. |

When `agent/` exists, teve ignores `agents/`.

## Agent files

Paths are relative to the agent directory.

| Path | Purpose |
| --- | --- |
| `agent.ts` | Required. Default-exports `defineAgent({ ... })`. |
| `instructions.md` | The system prompt. An agent needs this file, `instructions.ts`, or a file in `instructions/`. |
| `instructions.ts` | The system prompt as a module, in place of `instructions.md`. Default-exports `defineInstructions({ content })`. |
| `instructions/<name>.md`, `instructions/<name>.ts` | More parts of the system prompt. teve adds them after the file above, in the order of their names. |
| `extensions/<name>.ts` | Mount a shared [extension](extensions.md) under the prefix `<name>__`. |
| `tools/<name>.ts` | A tool named `<name>`. Default-exports `defineTool({ ... })`. |
| `skills/<name>.md` | A skill named `<name>`. |
| `skills/<name>/SKILL.md` | A skill named `<name>`, in its own directory. |
| `skills/<name>.ts` | A skill named `<name>`, as a module. Default-exports `defineSkill({ description, content })`. |
| `sandbox.ts` | Gives the agent a sandbox. See [Sandbox](#sandbox). |
| `sandbox/sandbox.ts` | The same file, for an agent that has a `sandbox/` directory. |
| `sandbox/workspace/**` | Files that every new sandbox of the agent starts with. |
| `channels/<name>.ts` | A channel named `<name>`. See [Channels](#channels). |
| `connections/<name>.ts` | A connection to an MCP server, named `<name>`. See [Connections](#connections). |
| `schedules/<name>.md`, `schedules/<name>.ts` | A schedule with a fixed cron, named `<name>`. See [Schedules](#schedules). |
| `schedules/<name>.ts` | With `defineDynamicSchedules`: schedules that a person or the agent creates while the agent runs. See [Dynamic schedules](#dynamic-schedules). |
| `memory/<slot>.ts` | A memory slot named `<slot>`. Default-exports `defineMemory({ ... })`. See [Memory](#memory). |
| `memory.ts` | One memory slot named `memory`, in place of a `memory/` directory. |
| `hooks/<name>.ts` | A hook named `<name>` (nested paths allowed). Default-exports `defineHook({ events })` from `@nautilusengineering/teve/hooks`. See [Hooks](./hooks.md). |

teve ignores files in `tools/`, `skills/`, and `instructions/` that are named `*.test.*` or `*.spec.*`. Tool files can import other files from the agent directory and packages from the project's `node_modules`. Tool names and skill names use letters, digits, `_`, and `-`.

A file in `tools/`, `skills/`, or `instructions/`, and `instructions.ts`, can default-export `defineDynamic(...)` instead. teve then builds the definition for each turn. See [Dynamic definitions](#dynamic-definitions).

## `defineAgent`

| Field | Default | Meaning |
| --- | --- | --- |
| `model` | Required | The model ID. The provider in the project config resolves it. A `defineDynamic` that returns an ID chooses the model for each turn. |
| `allowClientTools` | Off | Allows an identified caller to declare schema-only tools for a single turn. |
| `defaultTools` | Omitted | `true` enables optional built-ins and uses the default sandbox when the agent has no sandbox configuration. `false` suppresses automatic optional tools. Omitting the field retains the four automatic sandbox tools for agents that have a sandbox. |
| `maxSteps` | `20` | The most model calls that one turn makes. |
| `sessionTimeout` | `"30 days"` | How long a session waits for its next message before it ends. |
| `eventHistoryBytes` | `0` | How many bytes of the events of earlier turns a session keeps when it continues as a new workflow run. See [The events of earlier turns](#the-events-of-earlier-turns). |
| `compaction` | On | When the session replaces older messages with a summary. `false` turns it off. See [Compaction](#compaction). |
| `modelOptions` | None | `providerOptions` goes to the model's provider with every model call. See [Provider options](#provider-options). `promptCache` sets the cache breakpoints of the model calls. See [Prompt caching](#prompt-caching). `promptCacheKeepWarm` keeps the cache of a session that waits from expiring. See [Keep the cache of an idle session warm](#keep-the-cache-of-an-idle-session-warm). |
| `structuredOutput` | `"reply-tool"` | How the agent answers a message that has an `outputSchema`. `"provider"` asks the model's provider for its own structured output. See [A structured answer from the provider](#a-structured-answer-from-the-provider). |
| `harness` | teve's own loop | The loop that runs the agent's turns. `"claude-code"` runs them in Claude Code. See [Claude Code harness](#claude-code-harness). |

## `defineTool`

| Field | Default | Meaning |
| --- | --- | --- |
| `description` | Required | What the tool does, written for the model. |
| `inputSchema` | Required | A Zod schema, any Standard Schema, an AI SDK `jsonSchema()`, or a plain JSON Schema object. |
| `execute(input, ctx)` | Required | Runs the tool. Returns a JSON-serializable value. |
| `toModelOutput(output, ctx)` | None | Projects the tool result for the model. The client receives the original result in `tool.result`. |
| `timeout` | `"5 minutes"` | The longest that one attempt runs. |
| `retries` | `0` | How many times Temporal runs the tool again after a failure. |

teve validates the input before `execute` runs, except for a plain JSON Schema object, which has no validator. When `execute` throws, the model receives the error message as the result of the call.

### Project a tool result

```ts
import { defineTool, toolOutput } from "@nautilusengineering/teve/tools";
import { z } from "zod";

export default defineTool({
	description: "Look up an order.",
	inputSchema: z.object({ id: z.string() }),
	async execute({ id }) {
		return await findOrder(id);
	},
	toModelOutput(order) {
		return toolOutput.json({ status: order.status });
	},
});
```

`toModelOutput` receives the typed result of `execute` and can return a promise. Its context has `callId`, `toolName`, `getSandbox()`, and `defaultModelOutput(value)`. The projection context's `getSandbox()` resolves to `undefined` for agents without a sandbox. `defaultModelOutput(value)` uses text for a string and JSON for other values.

`toolOutput.text`, `toolOutput.json`, and `toolOutput.errorText` set what the model reads. An error projection still publishes a completed `tool.result` with the client output. Claude Code receives text or serialized JSON through its MCP bridge and marks error text as an MCP error.

`offloadContent({ maxBytes, fallback, toModelOutput })` builds a projector. Above 20,000 UTF-8 bytes by default, it tries to save the projected text or JSON under `/tmp/.eve/tool-results/` in the session's sandbox. The model gets the path and a short description. Each file is limited to 10 MiB. The helper retains at most 100 MiB and 100 files. When the result cannot be saved, `fallback: "summary"` gives the model a description. The default `"inline"` is subject to the model output limits.

### Return an image or PDF from a tool

`toolOutput.content` takes an ordered list of parts. A tool can return text and a file in the same projection.

```ts
import { defineTool, toolOutput, toolOutputPart } from "@nautilusengineering/teve/tools";
import { screenshot } from "./screenshot.js";

export default defineTool({
	description: "Take a screenshot.",
	inputSchema: { type: "object", properties: {} },
	execute: async () => ({ base64: await screenshot() }),
	toModelOutput: ({ base64 }) => toolOutput.content([
		toolOutputPart.text("Screenshot of the workspace."),
		toolOutputPart.file(base64, { mediaType: "image/png", filename: "workspace.png" }),
	]),
});
```

`toolOutputPart.fileUrl(url, options)` takes a public HTTPS URL. The worker validates the address and each redirect, then saves a snapshot. A result can declare up to four files. The worker verifies each file's signature and accepts images up to 3 MiB and 8,000 pixels per side, and PDFs up to 20 MiB. The session can keep up to 24 MiB of referenced media. When compaction drops messages, it carries forward the eight newest media references from those messages. Clear and compaction free quota when they drop an object's last reference.

If the worker has no artifact store, an explicit file projection gives the model an error. Both automatic and imported `read_file` return images and PDFs when the worker has an artifact store, and metadata when it has none. Claude Code returns a tool error for the model and keeps client descriptors when the worker has a store.

Supported Anthropic Messages and OpenAI Responses models receive media in the tool output. A supported [ChatGPT subscription model](#chatgpt-subscription-models) receives a PNG or JPEG image in the tool output, and a text note for any other file. OpenAI Chat and compatible image routes, Gemini, and supported Gateway routes receive files in a user message after the tool result group. Unsupported routes or file types receive a text note. For supported Anthropic Messages routes, the worker budgets 128 MB of base64-encoded tool media and up to 100 images per request on 200K-context models (600 on 1M-context models such as Sonnet/Opus 4.6+ and Claude 5), counting non-tool image attachments already in the prompt. The budget is 512 MB for OpenAI and 100 MB for Gemini, with a separate 50 MB limit on raw tool PDFs for OpenAI Responses and Gemini. Fixed Gateway routes use the matching provider's budget. Custom Chat-compatible endpoints apply their own input limits. If the budget is exceeded, newer tool media takes precedence and omitted files become text notes. Message attachments follow the normal attachment path and do not count against the byte budgets. The provider still enforces its own limits on the complete request and context.

Model matching covers Claude 3 and Claude 4 and 5 models named Sonnet, Opus, Haiku, or Fable. It also covers GPT-4o, GPT-4.1, GPT-5, GPT-6, o1, o3, o4, and Gemini 2.5 or 3 Flash and Pro. Gateway requests with explicit model fallback or provider order receive text notes.

See the [Anthropic request limits](https://platform.claude.com/docs/en/api/overview#request-size-limits), [OpenAI image limits](https://developers.openai.com/api/docs/guides/images-vision#image-input-requirements), [OpenAI file limits](https://developers.openai.com/api/docs/guides/file-inputs#usage-considerations), and [Gemini inline data limits](https://ai.google.dev/gemini-api/docs/file-input-methods).

When a tool stores media or a large JSON result, `tool.result.output` carries a `tool-artifact-result` object with `result`, optional `attachments`, and optional `fullResult`. The eve channel uses the same object as `call.settled.data.output`. The descriptor has an opaque handle, MIME type, size, kind, and optional filename. A host can use `resolveToolArtifact` after its session access check.

**Differences from eve.** teve snapshots HTTPS files and keeps the snapshots in a private, shared store. The store retains the files beyond compaction and across workflow runs. Oversized client JSON can refer to a stored result. Claude Code receives text and JSON projections and refuses tool media.

### Authorize a tool call

`ctx.getToken(provider, options?)` resolves a `TokenResult` with a bearer `token` and optional `expiresAt` and `providerSubject`. Expiry is Unix time in milliseconds. A provider uses the same definition as a connection's `auth`. A token-only provider defaults to an app principal. An interactive provider supplies `startAuthorization` and `completeAuthorization` and requires an authenticated user.

```ts
const token = await ctx.getToken(issueTrackerAuth, {
	authKey: "issue-tracker",
	displayName: "Issue tracker",
	connection: { url: "https://issues.example.com" },
});
const response = await fetchIssue(token.token);
if (response.status === 401) {
	ctx.requireAuth(issueTrackerAuth, { authKey: "issue-tracker" });
}
```

`options.connection` supplies connection metadata to the provider. When a tool has several providers without connector metadata, give them distinct `authKey` values. The key identifies the authorization flow. The display name labels the prompt.

If a call needs tool approval, it waits for approval before starting a sign-in. An interactive sign-in emits `signin.asked`. The existing connection callback route queues the callback, then the worker re-enters the same offered tool with the same caller, input, and approval. `signin.settled` reports the exchange outcome. The tool publishes its own result later, so a successful exchange can precede a tool error. Tokens stay in the worker and the provider persists grants for future calls.

Put `getToken` before side effects. If the tool does work before it reaches authorization, protect that work with an idempotency key based on `ctx.sessionId` and `ctx.callId`. Teve re-enters the tool once to start the challenge and once to exchange the callback and finish the call. If the worker cannot confirm an exchange, a later call can start a new sign-in. A second rejection of a newly issued token ends the call.

`teve start` serves the connection callback route for inline providers as well. Set `TEVE_PUBLIC_URL` to the address that the provider can reach. A custom host can mount `createConnectionCallbackRoutes`. The callback and provider resume data must fit within 32 KiB. Use Temporal payload encryption if the provider puts temporary exchange credentials in that data.

**Differences from eve.** Teve re-enters the tool to start authorization and uses `signin.asked` and `signin.settled`. Claude Code resolves existing tokens and refuses interactive sign-in.

### `disableTool`

`disableTool()` removes a tool that teve gives the agent. A file in `tools/` that default-exports its result removes the tool with the file's name: a [sandbox tool](#tools), `load_skill`, or the [schedule tools](#the-tools) of a definition.

```ts
// tools/write_file.ts
import { disableTool } from "@nautilusengineering/teve/tools";

export default disableTool();
```

`ctx` has these fields:

| Field | Meaning |
| --- | --- |
| `agent` | The agent name. |
| `sessionId` | The Temporal workflow ID of the session. |
| `session.id` | The same value as `sessionId`. |
| `session.turn.id` | The ID of the turn. A [dynamic function](#dynamic-definitions) and the callbacks of a [connection](#connections) read the same ID. |
| `session.turn.sequence` | The number of the turn in the session. The first turn has `0`. |
| `session.auth.current` | The sender of the message that the turn answers, or `null`. A channel names the sender, and so does `auth` of `sendMessage`. |
| `session.auth.initiator` | The sender of the session's first message, or `null`. It stays the same for the whole session. |
| `callId` | The model's ID for the call. It is the same on every retry. |
| `toolName` | The tool name. |
| `abortSignal` | Aborts when Temporal delivers cancellation to the tool's activity. This works with or without a sandbox on both harnesses. |
| `getSandbox()` | Returns a promise of the session's sandbox. The promise rejects when the agent has no sandbox. |

`${ctx.sessionId}:${ctx.callId}` is a stable idempotency key for a call.

`ctx.session` has eve's names. A sender has the fields that a message's `auth` has, such as `principalId` and `principalType`. See [Who the person is](#who-the-person-is). A tool that acts for a person reads the person there:

```ts
// tools/my_orders.ts
import { defineTool } from "@nautilusengineering/teve";
import { z } from "zod";

export default defineTool({
	description: "List the orders of the person who asks.",
	inputSchema: z.object({}),
	async execute(_input, ctx) {
		const caller = ctx.session.auth.current;
		if (caller?.principalType !== "user") throw new Error("This tool needs a signed-in person.");
		return await listOrders(caller.principalId);
	},
});
```

A tool reads the sender that a connection of the same turn gets a token for. A tool of an agent with a sandbox reads the same fields.

### Tool approval policies

Set `approval` on a tool to check its validated input before execution. Set a policy function on `defineAgent` to apply it across the agent's tools. If both apply, denial takes precedence over a request for approval, which takes precedence over policy approval. Framework controls and provider-executed tools are exempt.

```ts
import { defineTool } from "@nautilusengineering/teve";
import { always } from "@nautilusengineering/teve/tools/approval";

export default defineTool({
  description: "Publish a draft.",
  inputSchema: { type: "object" },
  approval: {
    request: always(),
    prompt: () => "Publish this draft?",
  },
  execute: async (input) => ({ published: input }),
});
```

A policy can return `true` or `"user-approval"` to ask, `false`, `undefined` or `"not-applicable"` to leave the decision to other policies, `"approved"` to allow, or `"denied"` to refuse. It can also return an object with `type` and an optional reason for approval or denial. The helper module exports `always()`, `never()`, `once()`, `steered()`, and `auto()`. The last uses an AI SDK decision model, defaults to `typesafe-ai/jev`, and asks when classification fails.

The native harness runs approval policies. Claude Code rejects them when loading the agent or resolving a dynamic tool. Approval callbacks have a cancellation signal and session and tool context. Response authorizers receive requester and responder identities. Credential and sandbox access are unavailable to policies.

An approval stays open for 24 hours by default, or use `approvalTimeout` on `defineAgent` and `approval.timeout` on a tool (`Duration` or `null` for no expiry). See [Workflow tools, approvals, and caching](./workflow-tools-and-caching.md). An expired, denied, or withdrawn request produces an error for that call. Sibling calls can continue while the person decides. `once()` remembers decisions by tool kind, source, and name across turns and clears. Approving a tool declared for one message never clears an authored tool. The session keeps up to 128 decisions and carries at most 64 KiB of decisions and 128 KiB of response receipts, evicting the oldest entries first.

A direct stream keeps the usual `tool.call` and `tool.result` or `tool.error` for covered calls. `tool.call` carries the model's input. `call.requested` carries the validated input when available. Denied and expired calls publish `tool.error`. Use the interaction events to show approval state.

The requester remains the tool's caller even when a separate reviewer approves the call. Use `ctx.approval.responder` to read the reviewer. If you define a `response` callback, it can authorize a different reviewer. `steered()` still requires the requester to respond when another person has steered the turn.

Chat SDK, A2A, and scheduled turns return `APPROVAL_UNAVAILABLE` for calls that need a person. Deferred tools and [MCP operations](./connection-approvals.md) use the resolved name and policies. Provider tools, framework controls, and explicit sign-in keep their usual paths.

### Client tools

A tool with an `outputSchema` and no `execute` waits for the client to supply its result. The native harness validates the input and applies any approval policy before the client can claim the call.

```ts
import { defineTool } from "@nautilusengineering/teve";

export default defineTool({
	description: "Read the timezone selected in the app.",
	inputSchema: { type: "object", additionalProperties: false },
	outputSchema: { type: "string", minLength: 1 },
});
```

A client tool waits for 15 minutes. The requester can claim it from one client instance and submit either a schema-valid output or an error. If the output is invalid, the claim remains active for a corrected submission. Cancelling the turn withdraws the claim. The dev chat keeps its claim in tab-local session storage so a reload can submit under the same claim.

The input and output schemas accept objects, arrays, strings, numbers, integers, booleans, null, and scalar `enum` values. Supported constraints include `properties`, `required`, boolean `additionalProperties`, `items`, `minItems`, `maxItems`, `minLength`, `maxLength`, `minimum`, `exclusiveMinimum`, and `maximum`. The loader rejects unsupported keywords. Each schema, input, and result has a 64 KiB UTF-8 JSON limit, a 24-level nesting limit, and an 8,192-node limit. The property names `__proto__`, `prototype`, and `constructor` are reserved. A submitted result cannot contain a data URL. The byte limit also applies to plain strings, including base64 without a URL prefix. Client tool interactions can use up to 512 KiB per turn, including their inputs and result schemas.

### Differences from eve

- Client tools and their `client-tool` interaction kind are teve additions. They require an identified requester on HTTP or an opted-in direct client. Chat SDK, A2A, and unattended turns return `CLIENT_TOOL_UNAVAILABLE` when a call reaches client execution. Claude Code refuses client tool definitions.
- Local subagents apply their root agent's approval policy and any policy on their own definition or tool. On Eve HTTP and opted-in direct sessions, the parent forwards approval requests to the identified task requester. Other channels and calls without an identified requester return an unsupported-interaction error. Client tools are available only in the root session.
- The agent policy applies to delegation, including `ctx.agent()`. For the `workflow` tool itself, only an explicit denial from the agent policy prevents execution. `eve__task_wait`, `eve__task_cancel`, and the provided `read_task` tool stay available for task management.
- Approval requests require an identified requester and responder. The trusted development authenticator supplies a local principal for browser chat.
- Denial notes and withdrawal messages use teve's own wording. Rejected calls carry `cause: { policy: "approval" }`. The default `auto()` classifier instructions are specific to teve.
- A protected tool input must fit in 96 KiB as JSON. `auto()` asks when an input exceeds its 64 KiB classifier limit. To restore a dynamic tool after a worker restart, set `dynamicDefinitions`. A worker that lacks the legacy dynamic snapshot refuses the call. The snapshot is local to the worker and can be evicted.
- Approval cards can appear beside an open question. The workflow defers a new approval prompt when a question is already open. The legacy question keeps its existing answer path. A program’s exclusive question fails if an approval or client tool already waits for input.

- When `defaultTools` is omitted, teve supplies the four sandbox tools only when the agent has a sandbox. Eve enables its optional defaults when the setting is omitted.
- When a tool opts into projection, each result has a 768 KiB limit per view. A turn can use up to 2 MiB of inline client output and 1.5 MiB of model output, measured as UTF-8 JSON. If a result exceeds the client limits, `tool.result` carries a stored result descriptor when available. Otherwise it carries a `result-unavailable` marker. Large model text is shortened with the number of bytes omitted. Model results that exceed the remaining turn budget produce an error for that call. Later results can still use the remaining budget.
- An invalid projection or a projector that throws gives the model an error after execution completes.

- A delegated tool reads its parent from `ctx.session.parent`. Teve's tool session has no `predecessor` or `schedule` field.
- eve starts a turn of its own for a message from another caller. In teve, such a message [joins the turn that runs](#a-message-during-a-turn). `session.auth.current` is the new sender from the moment that the message arrives. On turns that pin the requester for approvals, client tools, or tasks, tool calls keep the pinned identity. `session.turn.id` and `session.turn.sequence` stay the same.
- `session.turn.id` is the ID of the turn's first message. It is not the `turn_<n>` ID that [a cancel](#cancel-a-turn) takes. `session.turn.sequence` is the `<n>` of that ID.
- In `teve dev`, a connection counts a message with no sender as a development user. `session.auth.current` is `null` for that message.
- Only a tool reads the session's real `initiator` and `sequence`. The callbacks of a connection and the handlers of a channel get the current sender as `initiator` and `0` as `sequence`.
- A session that continued as a new workflow run on an earlier version of teve does not know its initiator, and `session.auth.initiator` is `null` there.

## Tools from eve

A file in `tools/` can add or replace an optional tool. The file name is the tool name that the model sees. `defaultTools: true` adds the four sandbox tools, `web_fetch`, and provider-managed `web_search` when the native Teve loop uses a supported model route. `defaultTools: false` keeps explicit tool files, catalog tools, skills, and scheduling tools. A same-name file that exports `disableTool()` removes an optional default.

```ts
// tools/glob.ts
export { default } from "@nautilusengineering/teve/tools/glob";
```

| Tool | Import from | Needs a sandbox | What it does |
| --- | --- | --- | --- |
| `bash` | `@nautilusengineering/teve/tools/bash` | Yes | Runs a command in the sandbox. |
| `read_file` | `@nautilusengineering/teve/tools/read_file` | Yes | Reads a file or lists a directory in the sandbox. |
| `write_file` | `@nautilusengineering/teve/tools/write_file` | Yes | Writes a text file in the sandbox. |
| `edit_file` | `@nautilusengineering/teve/tools/edit_file` | Yes | Replaces matching text in a sandbox file. |
| `glob` | `@nautilusengineering/teve/tools/glob` | Yes | Returns the paths of the files that match a glob pattern, such as `**/*.ts`. It returns 100 paths, or `limit` paths up to 1,000. |
| `grep` | `@nautilusengineering/teve/tools/grep` | Yes | Searches the content of files with a regular expression. It returns the paths of the files that match. With `outputMode: "content"` it returns the lines that match, and with `outputMode: "count"` the number of matches in each file. It returns 50 rows, or `limit` rows up to 200. |
| `web_search` | `@nautilusengineering/teve/tools/web_search` | No | Searches the web through AI Gateway or a direct model provider. |
| `web_fetch` | `@nautilusengineering/teve/tools/web_fetch` | No | Fetches an `https:` URL from the worker and returns the page as Markdown, text, or HTML. It follows up to ten redirects. It refuses a URL that leads to a loopback, private, link-local, or reserved address. It waits 30 seconds, or `timeout` seconds up to 120, and reads at most 5 MB. |
| `sleep` | `@nautilusengineering/teve/tools/sleep` | No | Waits `seconds` seconds, and then the turn continues. A message that arrives ends the wait. The model then reads `Stopped early because a new message arrived.`, and then the message, in the same turn. |
| `no_reply` | `@nautilusengineering/teve/tools/no_reply` | No | Ends the turn with no answer. The `turn.end` value then has an empty `text`. The model can give a `reason`, which stays in the conversation. |
| `ask_question` | `@nautilusengineering/teve/tools/ask_question` | No | Asks the person one question, with two or three options or none, and waits for the answer. The turn stops at a `question.asked` value, and [`answerQuestion`](#client-api) continues it. A message also answers the question when its text is the number, the label, or the ID of an option, or when the question has no options. Any other message withdraws the question. The model then reads `Stopped early because a new message arrived.`, and then the message, in the same turn. |
| `agent` | `@nautilusengineering/teve/tools/agent` | No | Starts a root copy and returns a [task receipt](#subagents-and-tasks). |
| `workflow` | `@nautilusengineering/teve/tools/workflow` | No | Runs a model-written JavaScript program in [code mode](#code-mode). |
| `read_task` | `@nautilusengineering/teve/tools/read_task` | No | Reads up to 40 recent events from a task. |

Each module also exports its named definition. Other named exports include `glob`, `grep`, `webFetch`, `sleep`, `noReply`, and `askQuestion`. The four sandbox exports are `bash`, `readFile`, `writeFile`, and `editFile`. When an agent imports one and has no sandbox configuration, it uses `DefaultSandbox`. This works when `defaultTools` is `false`. Explicit sandbox exports publish the raw result and use the built-in projector for the model. These exports use the same result budgets as authored projections. To change a tool, spread it into `defineTool`.

```ts
// tools/web_fetch.ts
import { defineTool } from "@nautilusengineering/teve";
import { webFetch } from "@nautilusengineering/teve/tools/web_fetch";

export default defineTool({
	...webFetch,
	description: "Fetch a page of the public documentation.",
	async execute(input: { url: string }, ctx) {
		if (new URL(input.url).hostname !== "docs.example.com") throw new Error("web_fetch reads only docs.example.com.");
		return webFetch.execute(input, ctx);
	},
});
```

The session workflow runs `sleep`, `no_reply`, and `ask_question` itself. None is an activity, so `timeout` and `retries` do not apply to them, and a file can change only their `description`. A `sleep` is a Temporal timer, and a question waits on a Temporal Update. Neither uses a worker while it waits, and both continue after a restart of the worker.

When tools ask multiple questions or request multiple sign-ins in one model step, the session presents one prompt at a time. Answer or dismiss the current prompt to see the next one. In earlier versions, a second prompt could replace the first and leave it unanswerable.

A question has no time limit. It waits until an answer or a new message arrives. The session's sandbox keeps running during that time, because the turn is still open.

A message with the `queue` policy also ends a `sleep` and withdraws a question, and it starts the next turn. [A message during a turn](#a-message-during-a-turn) describes the policies.

These tools differ from eve's in two ways:

- eve gives every agent `web_fetch`. teve gives it only to an agent with a `tools/web_fetch.ts` file, because the tool lets the model send a request to any public address.
- eve's `ask_question` returns `unavailable` in a session that no person can answer. In teve, such a session is one that a [schedule](#schedules) or a [dynamic schedule](#what-a-firing-does) started for itself. In every other session, the tool waits.

### Provider-managed web search

An agent can select Gateway search from its `tools/web_search.ts` file, independently of `defaultTools`.

```ts
import { webSearch } from "@nautilusengineering/teve/tools/web_search";

export default webSearch({ provider: "native", fallback: "exa" });
```

Gateway supports `"parallel"` (the default), `"exa"`, `"browserbase"`, and `"tako"` with the worker's Gateway credentials. For `"native"`, Teve selects the requested model vendor's search and uses `fallback` for Gateway models without native search. Direct OpenAI Responses, Anthropic, and Gemini models except known pre-Gemini-3 variants use their own search with the credentials configured for the model. Other direct routes omit the tool.

The provider runs the search. The direct client streams reported citations as `source` parts. If the provider rejects the tool before producing output, Teve retries the model step without search. When a Claude Code agent sets `defaultTools: true`, Teve omits automatic search. An explicit provider selector fails to load on Claude Code. An authored function named `web_search` works on either harness.

Before enabling a new manifest option such as `approval`, `toModelOutput`, `defaultTools`, or a provider search selector, deploy the new worker on every task queue. Enable the option in a later deploy once all workers use the new runtime.

## Browser chat

When a tool needs approval, the chat shows its input and the **Approve** and **Deny** buttons. You can add a denial note. Each card stays visible until the stream records the decision or the request ends. While an approval is open, the composer sends ordinary text. The workflow can match the requester's text to an approval option or use it to withdraw the request and steer the turn.

When a client tool opens, the requester can inspect its arguments and result schema. The card takes a JSON result or a plain-text error. Invalid submissions leave the card open for correction. The stream closes the card when the interaction settles.

`teve dev` serves a chat page and prints its address, such as `http://127.0.0.1:3000`. The page talks to the agent of the terminal chat. Each page load starts a session of its own, and **New chat** starts another.

The page is a React app in `ui/`. It uses `useTeveAgent`, which adds client tool operations to eve's `useEveAgent` hook. The client calls the routes of the [HTTP channel](#http-channel), which `teve dev` serves for the agent of the chat.

The server takes the port in `PORT`, or 3000. When `PORT` is unset and 3000 is taken, it takes the next free port up to 3020. `teve dev` listens on `127.0.0.1` only. `teve start` does not serve the page.

To build a page of your own, import the hook from `@nautilusengineering/teve/react`. It needs `react` in your project.

```tsx
import { useEveAgent } from "@nautilusengineering/teve/react";

export function Chat() {
	const agent = useEveAgent();
	return <button onClick={() => void agent.send("Hello")}>{agent.messages.length} messages</button>;
}
```

`useTeveAgent(options)` adds `sendWithClientTools(message, declarations, options?)`, `pendingInteractions()`, `claimTool(interactionId, claim)`, and `submitToolResult(interactionId, claim, result)`. The hook uses the configured base URL, headers, and auth for these calls. When attaching an existing `ClientSession` with its own transport configuration, pass the matching `httpClient`.

Serve your page from the same origin as the routes, or send `/eve` to `teve dev` with your dev server's proxy. `pnpm --dir ui dev` does that for teve's own page.

While a turn runs, the send button of teve's page is a stop button, which [cancels the turn](#cancel-a-turn). Enter still sends a message, and the message joins the turn. In a page of your own, call `agent.cancel()`.

## HTTP channel

For a Next.js app, [mount the session routes in the App Router](./next.md) with `@nautilusengineering/teve/next` and your Temporal client.

The HTTP channel supports native tool approvals. `POST /eve/v1/session/:sessionId` takes an `answers` array. An approval answer has an `interactionId` and an `optionId` of `"approve"` or `"deny"`. A denial can include `text`. Use the `Idempotency-Key` header or `idempotencyKey` body field to retry a batch. The route takes identity from its authenticator.

`GET /eve/v1/session/:sessionId/interactions` returns open approval requests and the caller's open client tools. The normal NDJSON stream records the call, approval, response, and settlement facts. Its `startIndex` cursor works after a pause. Message and response requests return after the workflow records them. The tool and the next model step can still be running when the response arrives.

Both message routes accept a `clientTools` array of `{ name, description, inputSchema, outputSchema }` declarations. The caller must be identified, and either `defineAgent` or `eveChannel` must set `allowClientTools: true`. Each declaration-bearing message gets its own turn. The array takes up to 16 declarations and 64 KiB of UTF-8 JSON. Names must be unique and cannot collide with the agent's tools or reserved framework names. If the runtime discovers a collision while resolving the catalog, the delivery fails before the model uses that catalog.

The HTTP channel is eve's session protocol under `/eve/v1`. A client starts a session with one request, sends each message with another, and reads the session's events from one stream. eve's browser client, eve's TypeScript client, and `curl` can call it. [eve's HTTP channel documentation](https://eve.dev/docs/channels/eve) describes the protocol.

| Route | What teve does |
| --- | --- |
| `GET /eve/v1/health` | Returns `{ "ok": true, "status": "ready" }`. This route needs no caller. |
| `POST /eve/v1/session` | Starts a session, and sends its first message when the body has a `message`. |
| `POST /eve/v1/session/:sessionId` | Sends a `message`, or answers a question with `answers`. An empty body reports whether the session runs. |
| `GET /eve/v1/session/:sessionId/interactions` | Lists open interactions. A client-tool descriptor gives the requester the input, output schema, expiry time, and `claimed` status. The claim secret stays with the claiming client. |
| `POST /eve/v1/session/:sessionId/interactions/:interactionId/claim` | Takes `{ claim }` and reserves the call for that client instance. |
| `POST /eve/v1/session/:sessionId/interactions/:interactionId/result` | Takes the claim and exactly one of `output` or `error`. The requester can correct an invalid result. |
| `GET /eve/v1/session/:sessionId/stream` | Streams the session's events as NDJSON, in eve's line format. `startIndex` names the first line, and `follow=false` ends the read at the last line. |
| `GET /eve/v1/session/:parentSessionId/subagents/:callId/:childSessionId/stream` | Streams the recorded local child for the principal who started the task. |
| `GET /eve/v1/session/:sessionId/descendants/stream` | Follows the opening event at the parent position named by Eve's `session.agent(opened)` reader. |
| `POST /eve/v1/session/:sessionId/cancel` | [Cancels the turn](#cancel-a-turn) that runs, and returns the `deliveryId` of the cancel. A `turnId` in the body names the turn to cancel. The stream then has `turn.settled` with the outcome `cancelled`. |
| `POST /eve/v1/session/:sessionId/end`, `/reset` | Ends the session. |
| `POST /eve/v1/session/:sessionId/clear` | [Clears the conversation](#clear-a-conversation) and keeps the session. Returns the `deliveryId` of the clear. The stream then has `context.settled` with the kind `clear`. |
| `POST /eve/v1/session/:sessionId/compact` | Returns 501. teve compacts a conversation by itself, and not on request. |

A session that never started, or that has ended, answers a command with eve's `409` and the code `session_not_active`. The ID of a session that the channel starts is `eve-<uuid>`, so its workflow ID is `teve:<agent>:eve-<uuid>`. The routes reach only such sessions. For the ID of any other session of the agent, such as the thread of a chat platform or an A2A context, they answer with the same `409`.

A file part of a message needs a `mediaType`. The part reaches the model when its `data` is an `https:` URL. For any other file part, the model reads a note that the file was not passed on.

`useTeveAgent().sendWithClientTools` validates declarations before starting an idle session. If the server definitively refuses a first send because of the declarations or channel settings, the hook ends the idle session it opened.

### Who may call the routes

`channels/eve.ts` sets who may call the routes. Its `auth` option is one of eve's route-auth policies, or an ordered list of them. The first policy that returns a caller accepts the request. A request that no policy accepts gets a `401` with the `WWW-Authenticate` challenges of the policies.

```ts
// channels/eve.ts
import { httpBasic, localDev } from "@nautilusengineering/teve/channels/auth";
import { eveChannel } from "@nautilusengineering/teve/channels/eve";

export default eveChannel({
	auth: [httpBasic({ username: "support", password: process.env.SUPPORT_PASSWORD ?? "" }), localDev()],
});
```

`@nautilusengineering/teve/channels/auth` exports eve's policies unchanged:

| Policy | The caller that it accepts |
| --- | --- |
| `localDev()` | A caller on this machine, while `teve dev` runs. It refuses a request that a browser sent for a page of another site. Under `teve start` it accepts no caller. |
| `httpBasic({ username, password })` | A caller with these HTTP Basic credentials. |
| `jwtHmac(config)`, `jwtEcdsa(config)` | A caller with a bearer JWT that has the signature, the issuer, and an audience from `config`. |
| `oidc(config)` | A caller with a bearer token from the OIDC issuer in `config`. |
| `vercelOidc()` | A caller with a Vercel OIDC token of the Vercel project that the process runs in. |
| `none()` | Every caller, as an anonymous caller. |
| A function of your own | The caller that the function returns for a `Request`. It returns `null` to pass the request to the next policy. |

[eve's authentication guide](https://eve.dev/docs/guides/auth-and-route-protection) describes each policy and its options.

To refuse a request with a status of your choice, a function of your own throws an error from `@nautilusengineering/teve/channels/auth`: `UnauthenticatedError` for `401`, `ForbiddenError` for `403`, `TooManyRequestsError` for `429`, or `HttpError` with any status from `400` to `599`. teve answers with that status and eve's JSON body. Any other error that the function throws answers `500`, even one that carries a `response`.

The policy decides who may call the routes. It ties no session to its caller: a caller that the policy accepts can send a message to any session of the channel whose ID it knows.

`eveChannel` accepts a default `turnPolicy`, plus [`clientContext` and `onMessage`](./workflow-tools-and-caching.md#http-client-context). A request can [steer or queue](#a-message-during-a-turn).

### Which agent has the channel

The paths of the routes are fixed, so one process serves the channel for one agent.

- `teve start` serves the channel for the agent that has a `channels/eve.ts`. It stops with an error when two channels have the same route.
- `teve dev` serves the channel for the agent of the chat. Without a `channels/eve.ts`, that agent has the channel with eve's default policy, `[vercelOidc(), localDev(), placeholderAuth()]`, which accepts a caller on this machine. `teve dev` does not serve the HTTP channel of any other agent.

### Differences from eve

- eve supplies the channel to a deployed agent that has no `channels/eve.ts`. teve supplies it only in `teve dev`.
- Teve adds the `clientTools` body field and the pending, claim, and result routes above. Use `@nautilusengineering/teve/http-client` or `useTeveAgent` from `@nautilusengineering/teve/react` to call them.
- `eveChannel` takes `auth`, `turnPolicy`, and teve's `allowClientTools`. eve's other options, such as `cors`, `uploadPolicy`, `onMessage`, `events`, and `fetchFile`, are not in teve.
- The caller that the policy accepts is the sender of each message that the caller sends. A [user-scoped connection](#connections) gets a token for that caller. A tool of your own reads the caller as [`ctx.session.auth.current`](#definetool).
- eve writes its events to the session's log. teve keeps its own, smaller events and translates them into eve's on each read. A line's index is one more than the offset of its item in the session's stream, so the indexes have gaps, and a `position` record moves a reader past each gap.
- A line has the time of its event. A line of streamed text, and the line of an event that an earlier version of teve published, has the time of the read.
- The routes pass a message, its `https:` files, and its `turnPolicy`. A message's `clientContext` and `outputSchema` have no effect, and a file that arrives as bytes does not reach the model.
- The HTTP channel serves [subagent streams](#subagents-and-tasks). A request for `GET /eve/v1/info` falls through the channel router.

## A2A channel

The A2A channel publishes an agent as an [A2A](https://a2a-protocol.org/) 1.0 server. Another agent reads the Agent Card, sends a message, and follows the task that the message starts. The channel is eve's `a2aChannel`, copied unchanged. [eve's A2A documentation](https://eve.dev/docs/channels/a2a) describes the methods, the task states, the options, and the checks on each request.

Write `channels/a2a.ts`. The `auth` option is required, and it takes the [policies of the HTTP channel](#who-may-call-the-routes).

```ts
// channels/a2a.ts
import { a2aChannel } from "@nautilusengineering/teve/channels/a2a";
import { jwtHmac } from "@nautilusengineering/teve/channels/auth";

export default a2aChannel({
	auth: jwtHmac({
		algorithm: "HS256",
		secret: process.env.A2A_JWT_SECRET ?? "",
		issuer: "https://orchestrator.example.com",
		audiences: ["support-agent"],
	}),
	card: { description: "Answers questions about orders." },
	plainHttp: "forwarded-https",
});
```

The channel has two routes, and `teve dev` and `teve start` serve both:

| Route | Purpose |
| --- | --- |
| `GET /.well-known/agent-card.json` | The Agent Card. It needs no caller. |
| `POST /eve/v1/a2a` | The JSON-RPC endpoint. The `route` option sets another path. |

The path of the Agent Card is fixed, so one project has one A2A channel.

teve serves plain HTTP, and the channel accepts a plain HTTP request only when the request names a loopback host, such as `127.0.0.1`. Put a proxy that terminates TLS in front of `teve start`, and set `plainHttp: "forwarded-https"`.

An A2A context and an A2A task are these things in teve:

| A2A | teve |
| --- | --- |
| Context | One session. It belongs to the caller that started it. The `contextId` is the session's ID, `a2a-<hash>` for a channel file named `a2a.ts`, so the workflow ID is `teve:<agent>:a2a-<hash>`. |
| Task | One turn of the session: the turn that the task's first message started. |
| Message ID | The ID of the message in the session. A message that a caller sends twice starts one turn. |

A caller answers a question from `ask_question` with a message that has the task's `taskId`. The text is the number or the label of an option, or the caller's own words.

A task whose tool call needs a [sign-in](#sign-in) to a connection is `TASK_STATE_AUTH_REQUIRED`. The task's status message has the sign-in's URL and code. The sign-in is for the caller that the channel's policy accepted, and the task continues when that person has signed in.

The Agent Card takes its name from the agent and lists the agent's skills. Its `version` is teve's version. Set `card.description`, because an agent in teve has no description of its own.

### Differences from eve

- `CancelTask` [cancels the turn](#cancel-a-turn) of the task and waits five seconds for the task's end, as in eve. A model call takes a few seconds to stop, so `CancelTask` can return a task that still works. The task is `TASK_STATE_CANCELED` soon after.
- A file part reaches the model only when it is an `https:` URL. For a `raw` file and for an `http:` URL, the model reads a note that the file was not passed on.
- A2A replies with text artifacts. A task in `TASK_STATE_INPUT_REQUIRED` waits for an answer to `ask_question`. A root tool call that requires human approval returns `APPROVAL_UNAVAILABLE`.
- eve owns a context by an attribute of its workflow run. teve keeps the owner in the memo of the session's Temporal workflow.
- eve reads a context from its own log. teve reads a context from the session with Temporal Queries, so every request needs a worker that runs. A read works for a context whose session has ended for as long as Temporal keeps the workflow's history.
- A request that waits for a task asks the session again after a pause of 100 ms to 1 second. A blocking `SendMessage`, `SendStreamingMessage`, and `SubscribeToTask` are such requests, and each sees a change up to a second late.
- Each request reads all the events of its context. A request on a context with a long history takes longer.

## Channels

A channel is a way into the agent. Each file in `channels/` is one channel, and the file name is the channel's name. teve has three of eve's channels: the [HTTP channel](#http-channel), the [A2A channel](#a2a-channel), and the Chat SDK channel, which this section describes.

The Chat SDK channel connects a chat platform to the agent. A person writes in a thread on the platform, and the agent answers in the same thread. One thread is one session.

The channel works with any [Chat SDK](https://chat-sdk.dev) adapter, such as `@chat-adapter/slack`, `@chat-adapter/discord`, or `@resend/chat-sdk-adapter`. The adapter signs in to the platform, checks its webhooks, and posts messages. The channel runs the session.

1. Install the Chat SDK, an adapter, and a state adapter.

	```bash
	pnpm add chat @chat-adapter/slack @chat-adapter/state-memory
	```

2. Write a file in `channels/`. The file name is the channel's name.

	```ts
	// channels/slack.ts
	import { createSlackAdapter } from "@chat-adapter/slack";
	import { createMemoryState } from "@chat-adapter/state-memory";
	import { chatSdkChannel, messageContentOf } from "@nautilusengineering/teve/channels/chat-sdk";

	export const { bot, channel, send } = chatSdkChannel({
		userName: "Support Bot",
		adapters: { slack: createSlackAdapter() },
		state: createMemoryState(),
	});

	bot.onNewMention(async (thread, message) => {
		await thread.subscribe();
		await send(messageContentOf(message), { thread, idempotencyKey: message.id });
	});

	bot.onSubscribedMessage(async (thread, message) => {
		await send(messageContentOf(message), { thread, idempotencyKey: message.id });
	});

	export default channel;
	```

3. Run `teve dev` or `teve start`, and give the platform the URL of the adapter's route.

An adapter named `slack` has the routes `GET /eve/v1/slack` and `POST /eve/v1/slack`. The `route` option changes the `/eve/v1` part, and the `routes` option sets the whole path of one adapter. `teve dev` and `teve start` serve the routes on the port in `PORT`, or on 3000. `teve info` lists them.

`bot` is the Chat SDK's `Chat` object. Your handlers decide which messages reach the agent, and `send` hands one over. `messageContentOf(message)` is the text of a message and its files. `message.text` alone leaves the files out. The memory state adapter keeps its data in one process. A project with more than one worker needs a state adapter that the workers share.

The channel does these things for each turn:

| When | What the channel does |
| --- | --- |
| A turn starts | Sets the typing status to `Working...`. |
| The model calls a tool | Sets the typing status to the text that the model wrote before the call, or to the tool's name. |
| The model writes its answer | Posts a message with the first text and edits it as more arrives, at most once a second. With `streaming: false`, it posts the whole answer once. |
| The agent asks a question with `ask_question` | Posts a card with one button for each option. An adapter with no cards gets the options as numbered text. |
| A person clicks a button | Answers the question, and replaces the buttons with the answer. |
| A person writes the number or the label of an option | Answers the question, as a click does. A question with no options takes any message as its answer. |
| A person writes anything else while a question waits | Withdraws the question. The agent reads the message in the same turn. |
| A person writes while the agent works | Adds the message to the turn that runs. [A message during a turn](#a-message-during-a-turn) says when the model reads it. |
| A person clicks a button of a question that no longer waits | Marks the card `No longer active`, and tells the person. |
| A turn fails | Posts a notice of the failure. |
| A turn is cancelled | Takes the buttons off the card of a question that waited, and marks the card `No longer needed`. It posts nothing else. |

The session of a thread is `<channel>:<thread ID>`, so its workflow ID is `teve:<agent>:<channel>:<thread ID>`. `idempotencyKey` is the ID of the message for the session. A message that a platform delivers twice with the same key runs one turn.

`send` takes `thread`, `auth`, `idempotencyKey`, `context`, and `turnPolicy`. `context` is a list of strings that the model reads before the message. `turnPolicy` is `"steer"` or `"queue"` for this message, and the `turnPolicy` option of `chatSdkChannel` sets it for every message. `send` returns a delivery. Its `result()` resolves when the turn stops, and its `stream()` yields eve's session events for the turn as they happen.

[eve's Chat SDK reference](https://eve.dev/docs/channels/chat-sdk/reference) describes the other options of `chatSdkChannel`.

### Files of a message

A file that a person attaches reaches the model when the handler passes `messageContentOf(message)` to `send`.

The model receives a PNG, JPEG, GIF, or WebP image of up to 3 MB, and a PDF of up to 20 MB. These limits are eve's. For any other file, and for a file that the adapter cannot download, the model reads a note that names the file and the reason.

The session keeps a reference to each file and none of its bytes. The worker downloads the file with the adapter for a model call, and keeps the last 16 files that it downloaded in memory. The adapter therefore needs a `rehydrateAttachment` method, which downloads a file after the webhook has returned. With an adapter that has none, the model reads a note in place of the file.

### Start a conversation from your side

`receive` on the function from [`createChannelHandler`](#worker-api) sends a message to the agent as if a person wrote it in a thread. The agent answers in that thread. `target` names the thread with `{ thread }`, or with `{ adapterName, threadId }`.

```ts
const handler = createChannelHandler({ registry, client });

await handler.receive({
	agent: "support",
	channel: "slack",
	message: "The nightly import failed. Tell the team what to check first.",
	target: { adapterName: "slack", threadId: "slack:C0123456789:1700000000.000100" },
});
```

`receive` also takes `context`, `turnPolicy`, `auth`, and `idempotencyKey`. `teve start` has no command for it, so call it from a process of your own.

### A channel of your own

`defineChannel` from `@nautilusengineering/teve/channels` defines a channel, as eve's `defineChannel` from `eve/channels` does. A channel can have routes, and it can read files with `fetchFile`.

A process that sends messages with `sendMessage` from `@nautilusengineering/teve/client` can use a channel to read the files of those messages. `channelFileUrl` from `@nautilusengineering/teve/client` names a file that the channel reads. The session keeps that name, and the worker calls the channel's `fetchFile` with the name's `url` for each model call. The [files of a message](#files-of-a-message) have the same limits and the same memory of 16 files.

```ts
// channels/files.ts
import { defineChannel } from "@nautilusengineering/teve/channels";

export default defineChannel({
	routes: [],
	async fetchFile(url) {
		const response = await fetch(url, { headers: { authorization: `Bearer ${process.env.FILES_TOKEN}` } });
		return response.ok ? { bytes: Buffer.from(await response.arrayBuffer()) } : null;
	},
});
```

```ts
import { channelFileUrl, sendMessage } from "@nautilusengineering/teve/client";

const file = channelFileUrl({ agent: "support", channel: "files", url: "https://files.example.com/123" });
for await (const event of sendMessage(client, {
	agent: "support",
	session: "s-1",
	text: "What does this screenshot show?",
	files: [{ url: file, mediaType: "image/png", filename: "screenshot.png" }],
})) {
	// ...
}
```

`fetchFile` returns the file's bytes, or `{ bytes, mediaType }`, or `null` when the file is gone. The model then reads a note in place of the file.

### Differences from eve

- teve has no other chat channel. eve's own channels for one platform, such as Slack, Discord, and Twilio, are not in teve, and neither is eve's MCP channel.
- eve stores each file of a message in the sandbox, where the agent's tools can open it. teve gives the file to the model only. A file that is neither an image nor a PDF therefore does not reach the agent. teve also downloads a file from the platform again when a later model call needs it and the worker no longer has it in memory, so a file that a person deleted becomes a note.
- A file that a handler passes to `send` as bytes does not reach the model. The model reads a note. Pass a file as a URL, as `messageContentOf` does.
- `channelFileUrl` is teve's own. eve stores a file when the message arrives, so a message that comes from outside a channel has no file that a channel must read later.
- A message that joins a turn waits for the turn's next model call. eve stops a model call that has not started its answer. teve lets the call finish.
- The `inputAnswer` option of `send` has no effect.
- The Chat SDK channel shows [sign-in](#sign-in) prompts. A root tool call that requires human approval returns `APPROVAL_UNAVAILABLE`.
- teve reports no audience and no space for a conversation.

## Durable event subscriptions

A channel can let the agent watch external events and handle them in the conversation that started the watch. Set `experimental.subscriptions` on the channel definition.

| Field | What it does |
| --- | --- |
| `catalog` | Lists event definitions with `name`, `description`, and `inputSchema`. It can be an array or a function that returns one, including an async function. |
| `onSubscribe({ auth, sessionId, subscription })` | Optionally checks whether the caller may start the watch. Throw to deny it or return `{ input }` to replace the watch's scope. |
| `onEvent({ auth, sessionId, subscription, event })` | Runs for each matching occurrence with the subscriber's identity. Return a message to start a turn or `null` to skip the occurrence. Throw `SubscriptionRevokedError` from `@nautilusengineering/teve/worker` to retire the watch. |

A channel route calls `args.experimental.subscriptions.emit(event, input, { id, data })`. A host can call `handler.emit({ agent, channel, event, input, occurrence })` on the `ChannelHandler` returned by `createChannelHandler`. Give each occurrence a stable `id` and reuse it when retrying. `emit` returns whether the occurrence matched a watch at intake. It returns `false` for a scope with no watch and starts no new workflow. Capacity errors reject the call.

The agent, channel name, event, and canonical input identify a route. Multi-tenant channels include the tenant or installation ID in `inputSchema` and authorize that scope in `onSubscribe`. Producers include the same identifier in the input they emit.

The agent uses these tools in the root session. A steered turn cannot start or stop a watch.

| Tool | What it does |
| --- | --- |
| `teve__search({ query: "subscriptions__<source>__" })` | Lists events and subscription input schemas for the channel named `<source>`. |
| `teve__subscribe({ source, event, input, ttlMs })` | Starts a watch and returns its ID and expiry. |
| `teve__subscription_stop({ id })` | Stops a watch. An authenticated owner can stop it from another root session with the same authenticator, principal type and ID, issuer, subject, and attributes. An anonymous owner can stop it only from the same session lineage. |

Each session can hold up to 64 watches and 64 KiB of active and pending registration state. A refresh keeps the watch ID and extends its expiry only while that watch is active.

Each delivered event starts its own turn. It waits behind an active turn or a human interaction and uses the subscriber's identity for tools and channel delivery. Messages from other callers wait for their own turn, and only the subscriber can answer a question from the event turn. Clearing the conversation with `/clear` preserves watches. Ending the session retires them.

### GitHub CI webhooks

`createGitHubCiChannel({ webhookSecret, onSubscribe, onEvent?, path?, maxBodyBytes? })` from `@nautilusengineering/teve/channels` serves GitHub's signed `check_suite.completed` and `workflow_run.completed` webhooks at `POST /github/webhooks` by default. `onSubscribe` authorizes a repository watch. The optional `onEvent` callback returns `false` to skip an occurrence. The route uses `X-GitHub-Delivery` to deduplicate redeliveries. It returns `413` before signature verification when the body exceeds `maxBodyBytes`, which defaults to 1 MiB. It returns `401` for missing or invalid signatures, `200` with `{ matched }` after intake, and `503` if emission fails.

### Differences from eve and rollout

teve's catalog and subscription tools use the `teve__` prefix. The first release requires a finite `ttlMs` from 120,000 milliseconds through 365 days. MCP `experimental.events` support is deferred.

Roll the workers with the `subscriptionRoute` workflow registered before enabling subscription routes on the task queue.

## Connections

A connection gives the agent the tools of an MCP server. A file in `connections/` defines one, and the file name is the connection's name. The definition is eve's, so `connect()` from `@vercel/connect/eve` works as its `auth`:

```ts
// agent/connections/linear.ts
import { connect } from "@vercel/connect/eve";
import { defineMcpClientConnection } from "@nautilusengineering/teve/connections";

export default defineMcpClientConnection({
	url: "https://mcp.linear.app/mcp",
	description: "Linear workspace: issues, projects, cycles, and comments.",
	auth: connect({ connector: "mcp.linear.app/linear", validate: true }),
});
```

`@vercel/connect/eve` imports its error classes from `eve/connections`, so a project that uses `connect()` installs `eve` too. teve recognizes those errors by name.

| Field | Meaning |
| --- | --- |
| `url` | Required. The server's HTTP endpoint. The server must support the Streamable HTTP transport or the SSE transport. |
| `description` | Required. What the connection gives the agent. The model reads it in the system prompt. |
| `auth` | How to get a token. teve sends the token as `Authorization: Bearer <token>`. See [Sign-in](#sign-in). |
| `headers` | Headers for every request to the server. A value can be a function of the session. |
| `tools` | `{ allow: [...] }` or `{ block: [...] }`, to limit the server's tools. |
| `protocolVersionDiscovery` | Set to `false` for a server that needs the older initialize handshake. |

`@nautilusengineering/teve/connections` also exports `defineInteractiveAuthorization`, `ConnectionAuthorizationRequiredError`, `ConnectionAuthorizationFailedError`, and the types of eve's `eve/connections`.

### How the model reaches the tools

An agent with a connection gets two more tools, with eve's names and descriptions:

| Tool | What it does |
| --- | --- |
| `teve__search` | Searches the tools of the agent's connections. A result has the tool's name, its description, and its signature. |
| `teve__tool` | Calls a tool by the name that the search returned, as `{ name, input }`. |

A connection's tool is named `<connection>__<tool>`, such as `linear__list_issues`. The system prompt lists each connection with its description. The server's tools are not in the model's tool list, because a server lists them only for a person who has signed in.

No tool of the agent can have the name of a connection, or a name that starts with `<connection>__`. An agent with a connection also cannot have a tool file named `teve__search` or `teve__tool`.

Each of the two tools runs as one activity with one attempt, and a connection has five minutes to answer a call. The model reads a result as text or as JSON. An image or a file in a result does not reach the model.

### Sign-in

teve asks the connection's `auth` for a token before each call. An `auth` with `startAuthorization` and `completeAuthorization` can ask the person to sign in:

1. The connection reports that it has no token for the person. The model sees the connection in a search as a tool with the connection's name, and `teve__tool({ name: "linear" })` starts the sign-in. A call of one of the connection's tools starts it too.
2. teve calls `startAuthorization` with a callback URL, shows the person the challenge, and waits. The wait is in the session workflow and uses no worker.
3. The person authorizes on the provider's page, and the provider sends the browser to the callback URL.
4. teve calls `completeAuthorization` with the callback, and runs the tool call with the token.

The wait ends without a token in three cases. The person declines. A message arrives, which withdraws the sign-in as it withdraws a question. Or the time runs out, after 10 minutes or at the challenge's `expiresAt`, whichever comes first. The tool call then fails, and the turn does not ask for the same sign-in again. The next turn can.

A [cancel of the turn](#cancel-a-turn) also ends the wait. The session then publishes `turn.cancelled` and no `signin.settled`, and it refuses the callback of that sign-in.

A token never enters the session's history. The calls of `getToken` and `completeAuthorization` and the requests to the server all happen inside one activity, and the token is neither its input nor its result. The history does hold the challenge, the `resume` value that `startAuthorization` returned, and the parameters of the callback, such as an OAuth `code`. `connect()` returns no `resume` value.

An `auth` with only `getToken` never asks the person. When it reports that it has no token, the tool call fails with its message.

Where the person sees the sign-in:

| Place | What it shows |
| --- | --- |
| Terminal chat | The provider's name, the URL, and the code. The turn continues when the person has signed in. |
| Browser chat | A card with a button that opens the provider's page, and the code. |
| Chat SDK channel | In a direct message, the URL and the code. In a shared thread, a notice, and the URL in a private message when the platform has one. The channel replaces the post when the sign-in ends. |
| HTTP channel | An `interaction.opened` line whose request has the kind `sign-in`, as in eve. |
| A2A channel | A task that is `TASK_STATE_AUTH_REQUIRED`, with the URL and the code in its status message. |

### Who the person is

A connection whose `auth` has `principalType: "user"`, as `connect()` has by default, gets a token for the sender of the message that the turn answers. A channel names the sender in the `auth` option of `send`. The Chat SDK channel passes what your handler passes, so pass `auth` to `send` in the channel file:

```ts
bot.onNewMention(async (thread, message) => {
	await send(messageContentOf(message), {
		thread,
		idempotencyKey: message.id,
		auth: {
			attributes: {},
			authenticator: "slack",
			principalId: message.author.userId,
			principalType: "user",
		},
	});
});
```

A message that comes through no channel names its sender in its own `auth`, with the same fields. `sendMessage` in `@nautilusengineering/teve/client` takes it as the `auth` option, and so does the `sendMessage` update:

```ts
sendMessage(client, {
	agent: "assistant",
	session: "main",
	text: "What is open in Linear?",
	auth: { attributes: {}, authenticator: "my-app", principalId: user.id, principalType: "user" },
});
```

A message with no sender cannot use such a connection. The tool call fails with eve's message that the connection is user-scoped.

`teve dev` is the exception. There, a message with no sender counts as a development user with the name of your OS user, so the terminal chat and the browser chat can sign in. `teve start` has no such user.

### The callback route

`teve dev` and `teve start` serve the route that the provider sends the person back to:

| Route | What it does |
| --- | --- |
| `GET` or `POST` `/eve/v1/connections/:name/callback/:attemptId/:token` | Hands the callback to the session that waits for it, and answers with a page that says the authorization is complete. It answers `404` when no sign-in waits for the callback. |

The callback URL starts with the address in `TEVE_PUBLIC_URL`. Set it to the address at which a browser reaches the routes, such as `https://agents.example.com`. `teve dev` uses its own address, such as `http://127.0.0.1:3000`, when the variable is unset. Without an address, a sign-in fails and the model reads the reason.

The last part of the URL names the session and carries a random value that the session made. The session accepts only a callback with that value, and it accepts one callback for each sign-in.

`teve start` always serves the callback route so that tools can discover inline providers at runtime. A server of your own can serve the route with `createConnectionCallbackRoutes` from `@nautilusengineering/teve/worker`.

### Differences from eve

- eve names the two catalog tools `eve__search` and `eve__tool`. teve names them `teve__search` and `teve__tool`.
- teve has MCP connections only. eve's OpenAPI connections and dynamic connections are not in teve.
- A connection file that sets `experimental`, `forwardPrincipal`, `instanceKey`, or `toolCall` does not load.
- eve announces an agent's connections in a message of their own. teve lists them in the system prompt.
- teve searches connections, deferred tools and schedules. It does not search deferred skills.
- eve checks a tool's input with a full JSON Schema validator. teve checks the types, the required fields, and the limits that its own validator knows, and the server checks the rest.
- eve keeps a connection's client for a session. teve opens a client for each call and closes it after the call.
- In eve, a second sign-in for the same grant waits on the first and shares its card. teve asks for one sign-in at a time. A second call that needs the same connection waits for the first sign-in.
- eve refuses a user-scoped connection for its `local-dev` caller. `teve dev` treats that caller, and a message with no sender, as a development user.
- eve finds a session by a hook of the Workflow SDK. teve's callback URL names the session's workflow.

## Schedules

A schedule starts the agent on a cron expression that you write in a file. Each schedule is one file in `schedules/`, and the file's path is the schedule's name: `schedules/billing/sweep.ts` is `billing/sweep`. For a schedule that a person or the agent creates while the agent runs, see [Dynamic schedules](#dynamic-schedules).

### A schedule with a prompt

A markdown file has the cron expression in its frontmatter, and the prompt as its body:

```md
---
cron: "0 9 * * 1"
timezone: America/New_York
---

Pull the open issues and post a summary to the metrics endpoint.
```

A module gives the same schedule with `defineSchedule`:

```ts
// agent/schedules/digest.ts
import { defineSchedule } from "@nautilusengineering/teve/schedules";

export default defineSchedule({
	cron: "0 9 * * 1",
	timezone: "America/New_York",
	content: "Pull the open issues and post a summary to the metrics endpoint.",
});
```

Each firing starts a new session and sends it the prompt. The agent calls its tools, and nobody reads its answer.

- The session's workflow ID is `teve:<agent>:schedule:<name>:<time of the firing>`.
- The session has no channel and no person. `ask_question` returns `unavailable`, and a tool call that needs a [sign-in](#sign-in) fails.
- The sender of the prompt is the app itself: `{ authenticator: "app", principalId: "eve:app", principalType: "runtime" }`.
- The session stays open until its `sessionTimeout`, like any session.

### A schedule with a handler

`run` is a function that teve calls at each firing. Use it to send to a channel, or to decide at the time of the firing what to send.

```ts
// agent/schedules/alerts.ts
import { defineSchedule } from "@nautilusengineering/teve/schedules";
import slack from "../channels/slack";

export default defineSchedule({
	cron: "*/15 * * * *",
	async run({ to, appAuth }) {
		const alerts = await newCriticalAlerts();
		if (alerts.length === 0) return;
		await to(slack, { adapterName: "slack", threadId: "slack:C0123ABC:1700000000.000100" }).send(
			`Summarize these alerts: ${alerts.join(", ")}`,
			{ auth: appAuth }
		);
	},
});
```

`run` receives these arguments:

| Argument | Meaning |
| --- | --- |
| `to(channel, target)` | Selects a target on one of the agent's channels. `send(message, options)` on the result starts a session there. The channel needs a `receive`, which the Chat SDK channel has. |
| `waitUntil(promise)` | Keeps the firing open until the promise settles. A firing has ten minutes. |
| `appAuth` | The app's own identity, for work that the agent does for itself. |

`send` needs an `auth`: who the session runs as. Pass `appAuth`, or the identity of a person whose [connections](#who-the-person-is) the work needs. The other options are those of [a dynamic schedule's `send`](#what-a-firing-does): `context`, `history`, `outputSchema`, `title`, `idempotencyKey`, `turnPolicy`, and `session`.

A send goes to the session of its target, so the agent has the thread's conversation and a person's reply continues it. With `session: "new"`, the send starts a session that only the schedule reaches.

`isScheduleAuth(auth)` from `@nautilusengineering/teve/schedules` is true for the app's own identity.

### When a schedule fires

`teve start` registers each schedule as a [Temporal Schedule](https://docs.temporal.io/schedule) with the ID `teve-cron:<agent>:<name>`, and prints what it created, updated, and deleted. A Temporal Schedule whose file is gone is deleted. A Temporal Schedule that someone paused in the Temporal UI stays paused.

| Field | Default | Meaning |
| --- | --- | --- |
| `cron` | Required | Five fields: minute, hour, day of the month, month, day of the week. Temporal reads the expression. |
| `timezone` | UTC | An IANA name, such as `America/Los_Angeles`. The schedule then keeps its local time across a change of the clocks. |
| `content` | | The prompt. A schedule has `content` or `run`. |
| `run` | | The handler. |

- Each firing is one workflow of the type `fixedSchedule`, with the ID `teve-cron-run:<agent>:<name>-<time>`. A firing that fails is a failed workflow.
- A firing runs once. teve does not run a failed firing again, because a handler can send a message that is not safe to send twice.
- A firing needs a worker. A firing that finds no worker waits on the task queue and runs when a worker starts.
- A worker of your own registers the schedules with `syncSchedules` from [`@nautilusengineering/teve/worker`](#worker-api).

`teve dev` registers no schedule, so no schedule fires on its cron there. To run a schedule of the chat's agent once, call the dev route:

```bash
curl -X POST http://127.0.0.1:3000/eve/v1/dev/schedules/digest
# {"scheduleId":"digest","sessionIds":["teve:weather:schedule:digest:2026-11-20T09:00:00.000Z"]}
```

Write a `/` in a name as `%2F`. An unknown name answers `404` with the names in `availableScheduleIds`.

### Differences from eve

- eve runs schedules with Vercel Schedules, or in the process of `eve start`. teve runs them with Temporal Schedules, so a schedule fires once however many workers run.
- Without a `timezone`, eve uses UTC on Vercel and the process timezone elsewhere. teve uses UTC.
- In eve, a session that a handler started records which schedule started it. In teve, such a session has no record of the schedule unless the send has `session: "new"`.
- eve's `ctx.session.schedule` is not on a teve tool's `ctx`.

## Dynamic schedules

A dynamic schedule is a schedule that a person or the agent creates while the agent runs, such as a reminder for tomorrow at nine. A file in `schedules/` defines one kind of schedule: what a schedule stores, who manages it, and what happens each time it fires. The definition is eve's `defineDynamicSchedules`, which eve marks as experimental. teve stores each schedule as a [Temporal Schedule](https://docs.temporal.io/schedule). For a cron expression that you write in a file, see [Schedules](#schedules).

```ts
// agent/schedules/reminders.ts
import { defineDynamicSchedules } from "@nautilusengineering/teve/experimental/schedules";
import { z } from "zod";
import slack from "../channels/slack";
import { findActiveAccount } from "../lib/accounts";

export default defineDynamicSchedules({
	description: "Reminders that the agent posts to the thread where a person asked for them.",
	inputSchema: z.object({ task: z.string().min(1).max(2000) }).strict(),
	// Bind the destination to the caller's session.
	preparePayload(input, context) {
		const threadId = context.channel.continuationToken;
		if (threadId === undefined) throw new Error("A reminder needs a chat thread to post to.");
		return { task: input.task, threadId };
	},
	// Recheck the creator's access on each firing.
	async auth({ principal }) {
		const account = await findActiveAccount(principal.principalId);
		return account === null ? null : { attributes: { team: account.team } };
	},
	async run({ payload, occurrence, to }) {
		await to(slack, { adapterName: "slack", threadId: payload.threadId }).send(
			`Do this task now.\nSchedule: ${occurrence.displayName}\nTask: ${payload.task}`
		);
	},
});
```

A definition's name is the path of its file under `schedules/`, so `schedules/billing/requests.ts` is `billing/requests`. `id` sets another name. teve stores each schedule under the definition's name. When you rename a file that has no `id`, the schedules of the old name are no longer listed and no longer run.

| Field | Default | Meaning |
| --- | --- | --- |
| `inputSchema` | Required | Checks the payload that the model or your code passes. Use a Zod schema, so that the model reads the payload's shape. |
| `auth` | Required | Says what the creator of a schedule may do now. See [What a firing does](#what-a-firing-does). |
| `run` | Required | Runs each time a schedule fires. |
| `id` | The file's path | The name of the definition. It has up to 64 letters, digits, `_`, and `-`, with `/` between segments. |
| `description` | None | Text that each management tool's description starts with. |
| `scope` | `byPrincipal` | Says which caller manages which schedules. `byPrincipal` gives each sender their own. A function of your own returns a name for the group of schedules that the caller manages, or `null` to refuse the call. |
| `scopes` | None | Named scopes, in place of `scope`, for schedules with more than one owner. Each tool then takes a `scope` input. |
| `preparePayload` | None | Checks and changes a payload before teve stores it. It runs on a create and on an update that replaces the payload. |
| `events` | None | The handlers `occurrence.dispatched` and `occurrence.failed`. |
| `tool` | `true` | `true` puts the tools in the model's tool list. `"deferred"` keeps them out of the list, and the model finds them with a search. `false` gives the model no tools, and your own code manages the schedules with [the client](#the-client). |
| `provider` | `temporalScheduleProvider()` | Where schedules are stored and what fires them. |

[eve's dynamic schedules documentation](https://eve.dev/docs/experimental/dynamic-schedules) describes each option, named scopes, and the contract of a provider.

### The tools

Each definition adds eight tools, one for each operation. The tools of `schedules/reminders.ts` are `schedule__reminders__create`, `schedule__reminders__update`, and so on. In a tool name, each `/` of the definition's name is a `-`.

| Tool | Input | What it does |
| --- | --- | --- |
| `create` | `name`, `expression`, `payload` | Creates a schedule. `name` is a label that several schedules can share. The result has the schedule's unique `name`, which every other tool takes. |
| `update` | `name`, and `expression`, `payload`, or both | Replaces the timing, the whole payload, or both. A new payload makes the caller the creator. |
| `get` | `name` | Returns the timing, the state, and the times of the create and the last update. |
| `list` | `cursor?`, `limit?` | Returns the caller's schedules, 20 at a time, or `limit` from 1 to 100. |
| `enable`, `disable` | `name` | Starts and stops the future firings. |
| `invoke` | `name` | Fires the schedule now, one extra time, as its creator. |
| `delete` | `name` | Deletes the schedule. |

No tool returns a schedule's payload or its creator. The state of a schedule is `active`, `inactive` after a `disable`, or `completed` when a one-time schedule's time has passed.

`expression` sets the timing:

| `type` | Fields | Meaning |
| --- | --- | --- |
| `delay` | `minutes`, from 1 to 525,600 | Once, that many minutes after the call, rounded up to the next minute. |
| `single` | `at` as `YYYY-MM-DDTHH:mm`, `timezone?` | Once, at that local time. |
| `cron` | `cron` with five fields, `timezone?`, `jitter?` | Every time the cron expression matches. `jitter` is a random delay of up to that many minutes, from 1 to 15. |

`timezone` is an IANA name, such as `America/New_York`. Without it, the time is UTC. Temporal reads the cron expression, so it takes what [a Temporal Schedule](https://docs.temporal.io/schedule#spec) takes.

When a write fails, no schedule is written and the model reads the reason. A payload that breaks `inputSchema`, an error that `preparePayload` throws, and a cron expression that Temporal refuses all fail a write.

With `tool: "deferred"`, the eight tools are not in the model's tool list, so their schemas use no tokens until the model needs one. The agent gets `teve__search` and `teve__tool`, as an agent with a [connection](#how-the-model-reaches-the-tools) does. The system prompt names the set, such as `schedule__reminders__`, with the definition's `description`. The model searches for that name and calls a tool with `teve__tool({ name, input })`.

A file in `tools/` with the name of a definition's tools takes their place. For `schedules/reminders.ts`, that file is `tools/schedule__reminders.ts`:

- A file that default-exports `defineTool(...)` gives the agent one tool, `schedule__reminders`, and none of the eight.
- A file that default-exports [`disableTool()`](#disabletool) gives the agent none of them. The definition still stores schedules, and your code manages them with the client.

### Who a schedule belongs to

A schedule belongs to the sender of the message that the turn answers. A channel names the sender in the `auth` option of `send`, and a message from no channel names its sender in its own `auth`, as for [a connection](#who-the-person-is).

- With `byPrincipal`, a sender lists, reads, and changes only the schedules that the same sender created.
- A message with no sender cannot manage schedules. The tool call fails with `Schedule create is not available in this context.` In `teve dev`, a message with no sender counts as a development user with the name of your OS user.
- teve stores the creator's identity with the schedule: the `principalType`, the `authenticator`, the `issuer`, the `principalId`, and the `subject`. It stores no attributes and no credentials.

`scope` and `preparePayload` receive what teve knows about the caller:

| Field | Meaning |
| --- | --- |
| `session.id` | The Temporal workflow ID of the session. |
| `session.auth.current` | The sender. |
| `session.schedule` | `{ definition, instance, occurrenceId }` in a session that a schedule started with `session: "new"`. |
| `channel.kind` | `channel:<name>` in a session of a Chat SDK channel. Otherwise `unknown`. |
| `channel.continuationToken` | The address of the conversation in a session of a Chat SDK channel: the ID of the thread. It is not set in a session that a schedule started with `session: "new"`. |
| `operation`, `name`, `scopeName` | The operation, the schedule's name, and the named scope of the call. |

### What a firing does

Each firing of a schedule is one occurrence. For an occurrence, teve does these things in order:

1. It checks the stored payload. Without a `preparePayload`, it checks the payload against `inputSchema` again.
2. It calls `auth` with the creator's identity. `auth` returns `{ attributes }` to run the occurrence as the creator with those attributes. `auth` returns `null` to refuse the occurrence.
3. It calls `run` with `payload`, `occurrence`, `auth`, `schedule`, `to`, and `waitUntil`.
4. It waits for the promises that `run` passed to `waitUntil`, and calls the `occurrence.dispatched` handler with the IDs of the sessions that `run` started.

`to(channel, target).send(message, options)` starts a session through one of the agent's channels. `channel` is the default export of a file in `channels/`, and the channel needs a `receive`. The Chat SDK channel has one, and its `target` is `{ adapterName, threadId }`. The HTTP channel and the A2A channel have none.

`options` has these fields:

| Option | Meaning |
| --- | --- |
| `clientTools` | Schema-only tools available to this message's turn. The agent must enable `allowClientTools`. |
| `context` | A list of strings that the model reads before the message. |
| `history` | Earlier conversation that the session does not have: a list of `{ role, text }`, with the role `user` or `assistant`. Each entry becomes a turn of its own, before the message and its `context`. |
| `outputSchema` | A JSON Schema for the answer. See [A structured answer](#a-structured-answer). |
| `title` | A title for a session that the send starts. Temporal shows it as the summary of the session's workflow. |
| `idempotencyKey` | The key of the send. Two sends with one key and one target are one message. |
| `session` | `"new"` or `"thread"`: which session gets the message. |

`session` says which session gets the message:

| `session` | The session | What the agent knows |
| --- | --- | --- |
| `"new"`, the default | A session that only this schedule reaches. | Only the message that `run` sent. |
| `"thread"` | The session that the target's conversation has. The send starts that session when the conversation has none. | The whole conversation of the thread. |

```ts
await to(slack, { adapterName: "slack", threadId: payload.threadId }).send(payload.task, { session: "thread" });
```

Use `"thread"` when a person replies to what the schedule posted, such as a question about a daily list. With `"new"`, that reply goes to the thread's own session, which did not see the post.

With `"thread"`, the message is a message of the conversation, as if the creator wrote it:

- The agent's answer and the person's later messages are in one session, `teve:<agent>:<channel>:<thread ID>`.
- A person can be present, so `ask_question` asks, a sign-in waits, and the schedule tools change schedules.
- A firing that arrives during a turn does not join that turn. It starts the next turn. Like any message, it ends a `sleep` and withdraws a question that waits.
- `scope` and `preparePayload` get no `session.schedule` in that turn.

With `"new"`, the session differs from a session of a person:

- It is a new session, also when `target` names a thread that has a session. Its workflow ID is `teve:<agent>:<channel>:eve-scheduled-send:<hash>`. The agent's answer goes to the target, and the session does not have the thread's earlier conversation.
- Its sender is the creator of the schedule, with the attributes that `auth` returned. A [user-scoped connection](#who-the-person-is) gets a token for the creator.
- No person is present. `ask_question` returns `unavailable`, and a tool call that needs a [sign-in](#sign-in) fails.
- The model cannot change schedules. The tools `create`, `update`, `enable`, `disable`, `invoke`, and `delete` fail, and `get` and `list` work. `run` can still change schedules, with `schedule` and with [the client](#the-client).
- A reply that a person writes in the thread goes to the thread's own session, not to this one.

#### A structured answer

With `outputSchema`, the model answers with data that matches the schema, and not with text. The delivery that `send` returns has the answer:

```ts
const delivery = await to(slack, target).send("Count the open tickets.", {
	outputSchema: { type: "object", properties: { count: { type: "number" } }, required: ["count"] },
});
waitUntil(
	delivery.result().then((result) => {
		if (result.status === "completed") console.log(result.data); // { count: 12 }
	})
);
```

- The model gets one more tool for the turn, `eve__reply`, whose input is the schema. The turn ends when a call of it succeeds. The channel posts nothing for that turn.
- The model reads what is wrong with an answer that breaks the schema, and can answer again.
- A turn that ends with no such answer fails. `result.status` is then `failed`, with the message `The agent could not produce a result matching the requested schema.`
- `waitUntil` keeps the occurrence open until the turn ends. An occurrence has ten minutes for each attempt.

The first two items describe the default. An agent with `structuredOutput: "provider"` gets [the answer from the model's provider](#a-structured-answer-from-the-provider), with no reply tool.

A message with `history` or `outputSchema` does not join a turn that runs. It starts the next one.

`schedule.disable()` and `schedule.delete()` act on the schedule that fired. `occurrence` has the schedule's `name`, its `displayName`, its `scheduleId`, the `collection`, the `scheduledAt` time, and an `executionId` that is the same on every attempt.

An occurrence can run more than once, because teve runs it again after a failure:

| What happens | What teve does |
| --- | --- |
| `auth` returns `null`, or the stored payload does not parse or no longer matches `inputSchema` | Fails the occurrence with no further attempt, and calls the `occurrence.failed` handler with the `reason`. |
| `auth` or `run` throws | Runs the occurrence again, up to ten attempts in about five minutes. Then it fails the occurrence and calls `occurrence.failed`. |
| A second attempt sends a message that an earlier attempt sent | Reaches the session of the earlier attempt, and starts no second turn. |

teve makes the key of a `send` from the occurrence, the target, and the message. A message that differs between attempts, such as one with the current time, starts a second session. Pass an `idempotencyKey` of your own for such a message, such as `` `${occurrence.executionId}:digest` ``.

A refused occurrence does not stop the schedule. To stop a schedule whose creator is gone, call `schedule.disable()` in `auth` before you return `null`.

### The client

`schedules(definition)` returns a client for the schedules of a definition. Your own code creates and manages schedules with it, with the same checks of `scope` as the tools.

```ts
// agent/tools/snooze.ts
import { defineTool } from "@nautilusengineering/teve";
import { schedules } from "@nautilusengineering/teve/experimental/schedules";
import reminders from "../schedules/reminders";

export default defineTool({
	description: "Remind the person of a task in one hour.",
	inputSchema: { type: "object", properties: { task: { type: "string" } }, required: ["task"] },
	async execute(input: { task: string }) {
		const client = await schedules(reminders);
		return await client.create({
			name: "snooze",
			expression: { type: "delay", minutes: 60 },
			payload: { task: input.task },
		});
	},
});
```

The client has `create`, `get`, `list`, `update`, `enable`, `disable`, `invoke`, and `delete`. For a definition with named scopes, pass the scope: `schedules(definition, { scope: "channel" })`.

The client works inside a tool's `execute` and inside `run`. It reads the caller from the tool call. Anywhere else, such as in a channel's route handler, it throws.

### Where teve stores a schedule

The default provider, `temporalScheduleProvider()`, stores each schedule as one Temporal Schedule in the worker's namespace.

- The ID of the Temporal Schedule is `teve-schedule:<namespace>:<name>`. `<namespace>` is a hash of the agent, the definition, and the scope of the creator. `temporal schedule list` and the Temporal UI show the schedules.
- The agent in the hash is the agent of the session. When a registry serves one agent folder under several names, each name has schedules of its own.
- The Temporal Schedule holds the timing. Its action starts a workflow of the type `scheduleOccurrence` on the worker's task queue, and the argument of that workflow holds the payload and the creator. teve stores a schedule nowhere else.
- Each occurrence is one workflow with the ID `teve-occurrence:<namespace>:<name>-<time>`. A failed occurrence is a failed workflow, with the reason.
- A firing needs a worker. A firing that finds no worker waits on the task queue and runs when a worker starts.
- Two occurrences of one schedule can run at the same time. A long occurrence does not delay the next one.
- A schedule fires under `teve dev` too, while `teve dev` runs.

`@nautilusengineering/teve/experimental/schedules/temporal` exports `temporalScheduleProvider`. `@nautilusengineering/teve/experimental/schedules/testing` exports eve's `inMemoryScheduleProvider`, which keeps schedules in the worker's memory and fires one only on an `invoke`. A provider of your own implements eve's `ScheduleProvider`, and calls `context.target.deliver` to hand an occurrence to teve.

### Differences from eve

- eve's default provider is Vercel Schedules. teve's is Temporal Schedules, and `vercelScheduleProvider` is not in teve.
- eve requests approval for schedule writes by default. teve's loader rejects `approval` on a dynamic schedule definition or one of its scopes.
- In eve, an approval policy can let the model change schedules in a session that a schedule started. In teve, the model cannot, unless the schedule sends with `session: "thread"`.
- A tool file with the name of one schedule tool, such as `tools/schedule__reminders__create.ts`, does not load. Replace the whole set with `tools/schedule__reminders.ts`.
- eve's Vercel provider refuses a cron expression with a name such as `MON`, and one that sets both a day of the month and a day of the week. Temporal takes both. An expression that sets both days fires only on a day that matches both.
- `context.channel.metadata` is always empty. For a Chat SDK channel, the thread is in `context.channel.continuationToken`.
- A tool of your own cannot read `ctx.session.schedule`. `scope` and `preparePayload` can.
- teve does not read the `id` of a `history` entry.
- When the model calls `eve__reply` together with other tools in one step, eve refuses the answer and the model answers again after their results. teve takes the answer.
- `session: "thread"` is teve's own. In eve, a scheduled send always starts a session that only the schedule reaches.
- eve's provider decides how often an occurrence runs again. teve runs one up to ten times.
- eve never fires a schedule under `eve dev`. A dynamic schedule fires under `teve dev`.

## Skills

A skill is a markdown file that the model reads only when a task needs it. The system prompt lists each skill's name and description. The model calls the built-in `load_skill` tool to read the rest.

The description comes from `description` in the file's frontmatter. Without frontmatter, the description is the first line of the file.

```md
---
description: What to pack for a trip, based on the weather at the destination.
---

1. Call `get_weather` for the destination.
2. Below 10°C, list a coat, gloves and a hat.
```

A skill can also be a module. `skills/<name>.ts` default-exports `defineSkill`, which takes the `description` and the `content`:

```ts
import { defineSkill } from "@nautilusengineering/teve/skills";

export default defineSkill({
	description: "Use for the rules of the house.",
	content: "No noise after ten.",
});
```

### Differences from eve

- eve's `defineSkill` takes `files`, `deferred`, `license`, and `metadata`. teve refuses `files` and `deferred`, and ignores the other two. A skill with files is a `skills/<name>/` directory.
- eve's tool is `eve__skill`. teve's is `load_skill`.

## Compaction

A session sends its conversation to the model on every model call. Before a model call, teve checks how many tokens the conversation needs. When the count nears the model's context window, teve asks a model for a summary of the conversation. The summary then replaces the older messages, and the most recent messages stay word for word. Compaction is on by default.

`compaction` in `defineAgent` has these fields:

| Field | Default | Meaning |
| --- | --- | --- |
| `threshold` | `0.9` | The share of the context window at which the session compacts, above `0` and at most `1`. |
| `backgroundThreshold` | Off | [Background compaction](./background-compaction.md). |
| `model` | The model of the turn | The model that writes the summary. |
| `contextWindow` | From the AI Gateway | The model's context window in tokens. |

```ts
export default defineAgent({
	model: "anthropic/claude-sonnet-4.5",
	compaction: { threshold: 0.75 },
});
```

teve learns the context window from the AI Gateway's public list of models, when the Gateway resolves the agent's model. With a `provider` in the project config, or for a model that the Gateway does not list, set `contextWindow`. Without a context window, the session compacts at 100,000 tokens.

A compaction does these things:

- **It counts.** The count is the input tokens that the provider reported for the last model call, plus an estimate of the messages since. The estimate is four bytes of JSON for a token, multiplied by how far the provider's last count was above the estimate of the same model call. Before the first model call of a session, that factor is 1.6.
- **It writes a summary.** The summary is one model call. It reads the conversation, and the summary of the compaction before it. Its text does not go to the session's stream.
- **It keeps recent messages.** The session keeps up to 10 messages and up to 20,000 tokens, or half of the room that the conversation has when that is less. A tool result of more than 2,000 characters is shortened, with a note for the model. The last message that a person wrote always stays.
- **It keeps less when that is not enough.** The instructions, the tools, the summary, and the kept messages must fit in half the context window. When they do not, the session keeps only the text of the recent messages, and then only the summary.

The request for a summary must fit the model that writes it. teve shortens long messages in the request, oldest first, and then leaves the oldest messages out with a note. With a `model` in `compaction`, teve looks up that model's context window too. A `model` that the Gateway does not list is taken to have the context window of the turn's model.

When the instructions and tools are over the threshold, the turn fails with a `turn.error`. Shorten the instructions, remove tools, or raise `threshold`.

The compacted conversation starts with the user message `Summary of our conversation so far:` and the summary as the model's answer to it. `getMessages` returns the compacted conversation, so it no longer has the older messages. The session's stream still has the events of the last turn, and the `events` Query also returns [the events of earlier turns](#the-events-of-earlier-turns) that the agent keeps.

A compaction publishes `context.started` and `context.settled` on the session's stream. See [Client API](#client-api).

When the summary's model call fails, the turn fails with a `turn.error` and the conversation stays as it was.

### Differences from eve

- eve reads context windows from a catalog at build time. teve asks the AI Gateway while the worker runs, and keeps the list for an hour.
- eve adds the estimate of new messages to the provider's count as it is. teve first multiplies the estimate by the session's ratio of the two.
- eve keeps at least 2,000 characters of every message in the request for a summary. teve also leaves out the oldest messages when the request is still too long.
- eve has `compact()` for a client. teve compacts only when a model call is over the threshold. A client can [clear a conversation](#clear-a-conversation).
- eve moves a session to a new workflow run after a compaction. teve moves a session when Temporal says that its history is large.
- `compaction: false` and `compaction.contextWindow` are teve's.

## Provider options

`modelOptions.providerOptions` holds options for the model's provider, as in eve. teve passes them to the AI SDK with every model call of teve's own loop: the model calls of a turn, and the call that writes the summary of a [compaction](#compaction). An agent on the [Claude Code harness](#claude-code-harness) takes only `anthropic.effort` from them.

```ts
export default defineAgent({
	model: "claude-sonnet-5-5",
	modelOptions: { providerOptions: { anthropic: { effort: "low" } } },
});
```

The value has one JSON object for each provider's name, like `providerOptions` of the AI SDK's `streamText`. With the agent above, `@ai-sdk/anthropic` sends `output_config.effort` as `"low"`. teve does not check what a provider's object holds. The provider does.

For a model of the AI Gateway, teve adds its [cache option](#prompt-caching) to `providerOptions.gateway`:

- With the default cache, teve sets `caching` to `"auto"` unless the agent's options set `caching`. `{ gateway: { caching: false } }` turns the Gateway's automatic caching off.
- With `promptCache.anthropic.ttl: "1h"`, teve places its own breakpoints and removes a `caching: "auto"` of the agent's.

An agent on the [Claude Code harness](#claude-code-harness) gets none of these Gateway options. It takes only `anthropic.effort` of its own provider options.

### Differences from eve

- eve adds three options of its own to a model call: the sender as `anthropic.metadata.userId` or `openai.safetyIdentifier`, the session as the Gateway's session ID, and a prompt cache key for an OpenAI model. teve adds none of them.
- A dynamic `model` resolver can return `{ model, modelOptions, reasoning, maxOutputTokens, modelContextWindowTokens }` to override `agent.ts` per turn or step.

## A structured answer from the provider

A message with an `outputSchema` gets an answer that matches the schema. By default the model gives the answer with the reply tool, `eve__reply`, as in eve. With `structuredOutput: "provider"`, teve asks the model's provider for its own structured output:

```ts
export default defineAgent({
	model: "claude-sonnet-5-5",
	structuredOutput: "provider",
});
```

| | `"reply-tool"`, the default | `"provider"` |
| --- | --- | --- |
| What a model call of the turn gets | One more tool, `eve__reply`, whose input is the schema. | The AI SDK's `output: Output.object({ schema })`, and no reply tool. `@ai-sdk/anthropic` sends the schema as `output_config.format`. |
| Where the answer is | The input of the tool call. | The text of the turn's last model call, read as JSON. |
| An answer that breaks the schema | The model reads the problem and can answer again. | The turn fails. |
| Which schemas work | A schema that the provider takes as a tool's input. | A schema that the provider's structured output takes. |
| What a reader of the stream gets | No text. | The JSON as `text.delta` values. A session of a [channel](#channels) posts it to the chat. |

In both cases `turn.end` and the result of the `sendMessage` update have the answer as `data` and an empty `text`. A turn that ends with no answer that matches the schema fails with `The agent could not produce a result matching the requested schema.`

The agent's tools work with both settings. With `"provider"`, the model can call tools first, and the answer is the text of the model call that calls none.

Anthropic's structured output takes fewer schemas than a tool's input does. For a schema that it refuses, `@ai-sdk/anthropic` sends a tool of its own named `json` in place of `output_config.format`. Such a schema has an object that takes any keys, more than ten optional properties, or a reference to itself. The reply tool is the default for that reason, and because it is what eve does.

`@ai-sdk/anthropic` rebuilds the schema before it sends it. It writes the keys of each schema object in an order of its own, with `description` before `type`. It adds `additionalProperties: false` to each object, and it moves keywords that Anthropic refuses, such as `minLength`, into the description.

A worker from `createTeveWorker` puts the keys back in the order that the message gave them, for a model of `@ai-sdk/anthropic`. It keeps what the provider added and what it moved. A schema that the provider has nothing to change in therefore reaches Anthropic as the JSON text of the message's `outputSchema`. Anthropic answered more than twice as fast for that order in a comparison on 2026-11-23, and [How teve works](how-it-works.md#what-the-order-of-the-schemas-keys-costs) has the numbers.

An agent on the [Claude Code harness](#claude-code-harness) cannot answer a message that has an `outputSchema`, with either setting.

eve has no setting like `structuredOutput`. Its structured answer is always the reply tool.

## Prompt caching

A session sends its instructions, its tools, and its whole conversation on every model call. Anthropic can cache that text, and a call that reads it from the cache pays a tenth of the input price for it. teve's own loop marks where the cache ends, as eve does. Each mark is a cache breakpoint.

Every model call of an Anthropic model gets four breakpoints:

- One on the last tool.
- One on the instructions.
- One on the last message of the conversation.
- One on the last assistant message before that one.

A turn's first model call therefore reads the instructions, the tools, and the conversation up to the turn before from the cache. It writes the new messages to the cache for the next call. The breakpoints are in the model call only. `getMessages` returns the conversation without them.

Caching is on with no setting for a model that teve knows as Anthropic's. `modelOptions.promptCache` changes how long the cache lives:

```ts
export default defineAgent({
	model: "claude-sonnet-5-5",
	modelOptions: { promptCache: { anthropic: { ttl: "1h" } } },
});
```

| `promptCache.anthropic` | What the model calls get |
| --- | --- |
| Not set | Breakpoints with the 5-minute cache, for an Anthropic model. No breakpoint for any other model. |
| `{}` or `{ ttl: "5m" }` | Breakpoints with the 5-minute cache. Set it for a model that teve cannot know as Anthropic's. |
| `{ ttl: "1h" }` | Breakpoints with the 1-hour cache. |

Anthropic keeps a cache entry for 5 minutes from its last read, or for 1 hour. A 1-hour write costs twice the input price, and a 5-minute write costs 1.25 times the input price. The 1-hour cache pays when the turns of a session often come more than 5 minutes apart and less than an hour apart. Not every Claude model takes a 1-hour cache.

Anthropic does not cache a prompt below a minimum length, which depends on the model. A call with a short prompt reports no cache tokens and costs what it did before.

The worker decides which model is Anthropic's from the provider that resolves the model:

| The model's provider | What the model calls get |
| --- | --- |
| A provider whose name has `anthropic`, such as `@ai-sdk/anthropic` | Breakpoints. |
| A Bedrock provider, for a model ID that has `anthropic` | Breakpoints. Any other Bedrock model, such as an application inference profile, needs `promptCache.anthropic`. |
| The AI Gateway, for a model ID that starts with `anthropic/` | The Gateway's automatic caching: `providerOptions.gateway.caching` is `"auto"`, and `cacheAnchorMessageIndex` is `0`. With `ttl: "1h"`, teve places its own breakpoints and leaves the Gateway's caching off, because the Gateway ignores a 1-hour cache under its automatic caching. |
| The AI Gateway, for any other model | The Gateway's automatic caching. A turn of an agent with `promptCache` fails with a `turn.error` that says so. |
| Any other provider | No cache option, unless the agent sets `promptCache.anthropic`. |

An agent on the [Claude Code harness](#claude-code-harness) gets no breakpoints from teve. Claude Code caches by itself.

The session's stream has the usage of each model call. The `finish` part on the stream's `model` topic has `usage.inputTokens` with `total`, `noCache`, `cacheRead`, and `cacheWrite`. With `@ai-sdk/anthropic`, `usage.raw` is the usage as Anthropic's API reported it. Its `cache_creation.ephemeral_1h_input_tokens` and `cache_creation.ephemeral_5m_input_tokens` say which cache a write went to.

### Keep the cache of an idle session warm

Anthropic drops a cache entry 5 minutes or 1 hour after the last request that wrote it or read it. A session that waits longer pays for a write of its whole prompt at its next model call. With `modelOptions.promptCacheKeepWarm`, a session that waits for a message sends its prompt to Anthropic again shortly before the entry expires. The request has no room for an answer, so Anthropic reads the prompt from the cache, starts the entry's time again, and returns at once. The option is off by default.

```ts
export default defineAgent({
	model: "claude-sonnet-5-5",
	modelOptions: {
		promptCache: { anthropic: { ttl: "1h" } },
		promptCacheKeepWarm: true,
	},
});
```

| `promptCacheKeepWarm` | Default | Meaning |
| --- | --- | --- |
| `true` | | Keeps the cache warm with the two defaults below. |
| `interval` | `"50 minutes"` with `ttl: "1h"`, and `"4 minutes"` with the 5-minute cache | How long after the session's last request to Anthropic the next keep-warm request goes out. A model call of a turn and a keep-warm request both count. The loader refuses an interval that is not shorter than the cache lives. |
| `maxIdle` | `"24 hours"` with `ttl: "1h"`, and `"1 hour"` with the 5-minute cache | How long a session that gets no message keeps its cache warm. The time starts when the session's last turn ends. After it, the session sends no request until its next turn. |

Set the two times as you set `sessionTimeout`: a string such as `"45 minutes"`, or a number of milliseconds.

A keep-warm request costs one cache read of the prompt, which is a tenth of the input price or less. A write to the 1-hour cache costs twice the input price. On `claude-sonnet-5-5`, a read costs a twentieth of the input price, so one write costs as much as 40 reads. A session that stays quiet for about 33 hours has then paid as much for its reads as for the write that they save. A session that gets a message most days comes out ahead with the default `maxIdle`. Lower `maxIdle` for a session that is quiet for days at a time.

The 5-minute cache needs 15 requests an hour, and one write to it costs as much as 25 reads on `claude-sonnet-5-5`, which is 100 minutes of requests. So its default `maxIdle` is one hour. For a session that waits longer than that between messages, use `ttl: "1h"`.

The request is the session's last model call again: the same instructions, tools, and provider options, the same four breakpoints, and the conversation up to its last message of a user or of a tool. Two things differ:

- It has no stream, and its `max_tokens` is `0`. Anthropic then returns no content and bills no output token.
- A session whose last turn answered with [the provider's structured output](#a-structured-answer-from-the-provider) sends the schema too, and `max_tokens` is `1`. Anthropic refuses `0` for a request that has a schema, and the schema is part of what it caches. That request bills one output token.

A keep-warm request changes nothing that a person reads. The conversation stays as it was, `getMessages` returns the same messages, and the stream's `events` and `model` topics get nothing, so a channel posts nothing and a client shows nothing. A message that arrives while the request runs does not wait for it.

A session sends no keep-warm request in these cases:

- The session has had no model call that used the cache, or a [clear](#clear-a-conversation) removed its conversation. A model call uses the cache when Anthropic reports tokens that it read from the cache or wrote to it. A call that failed did not, and neither did a call whose prompt is below the model's minimum length. The next model call that uses the cache starts the requests.
- The agent is on the [Claude Code harness](#claude-code-harness). Claude Code caches by itself.
- The model gets no breakpoints from teve, or `@ai-sdk/anthropic` does not call it at Anthropic's own API. A model of the AI Gateway, of Bedrock, or of Vertex is left out, because nothing has sent such a request there.
- A keep-warm request read nothing from the cache, because the entry was gone. The request then wrote the prompt, and the session lets that entry expire.
- A keep-warm request failed three times in a row, or the session could not send it before the entry expired, for example because no worker ran.

In each of the last two cases the session starts again after its next model call.

A session takes the option from the agent when a turn starts. If you remove the option from an agent, a session that already waits goes on with its requests until its next turn or its `maxIdle`. To stop them sooner, end the session with [`endSession`](#client-api).

The stream has a third topic, `cache`, with what the session did. No client and no channel reads it. Each item is a `CacheEvent`, a type that `@nautilusengineering/teve/client` exports, with the time `at` in milliseconds:

| `type` | Other fields | Meaning |
| --- | --- | --- |
| `keep-warm.sent` | `read`, `written`, `uncached`, `output`, `idleMs` | A request returned. `read` and `written` are the tokens that Anthropic read from the cache and wrote to it. `uncached` is the input tokens after the last breakpoint, `output` is the tokens of an answer, and `idleMs` is how long the session had waited. |
| `keep-warm.failed` | `message` | A request failed. |
| `keep-warm.ended` | `reason` | The session sends no more requests until its next model call. `reason` is `"idle-limit"`, `"missed"`, `"expired"`, or `"failed"`. |

```ts
import { WorkflowStreamClient } from "@temporalio/workflow-streams/client";
import { sessionWorkflowId } from "@nautilusengineering/teve/client";

const stream = WorkflowStreamClient.create(client, sessionWorkflowId({ agent: "router", session: "public" }));
for await (const item of stream.subscribe(["cache"], 0, { resultType: true })) {
	console.log(item.data);
}
```

Read the topic to check a run, and not to watch every session. A read of the stream is a Temporal Update, and Temporal limits the Updates of one workflow. A run that continues as new keeps the items since the session's last turn, and the older items go.

A request adds eleven events to the history of the session's workflow run, and one of them holds the whole prompt, as the event of every model call does. A session that waits therefore continues as a new run when Temporal says that its history is long, also when no turn runs. The next run goes on with the same wait.

A session that is open when a worker gets this version waits as it did. Its next turn loads the agent with the option, and the requests start after that turn. No session has to be ended or started again. A worker of an earlier version cannot continue a session that has sent a keep-warm request. See [Limits of this version](how-it-works.md#limits-of-this-version).

### Differences from eve

- eve has no option like `promptCacheKeepWarm`.
- eve reads the provider from the model instance in `agent.ts`. teve's `model` is an ID, so the worker asks its provider for the model and reads the provider's name from it. The session's workflow gets the answer with the agent, at the start of each turn.
- eve sends the base of the system prompt as a message of its own, before the sections that differ by session. teve has one system prompt for an agent, and it sends it whole.
- eve refuses `promptCache` on a Gateway model of another vendor when it builds the agent. teve's files do not name the provider, so the turn fails.

## Memory

Memory gives an agent context that outlives a session and a summary. Each memory slot binds a provider, which stores and finds the memory, to a scope, which says who shares it. The contract is eve's.

```ts
// agent/memory/notes.ts
import { defineMemory, defineMemoryProvider, defineTool } from "@nautilusengineering/teve";
import { z } from "zod";

export default defineMemory({
	description: "Notes from earlier conversations.",
	scope: ({ agent }) => agent,
	provider: defineMemoryProvider({
		recall: {
			async "turn.started"(ctx) {
				const rows = await notes.search(ctx.memory.scope.key, ctx.messages);
				return { messages: rows.map((row) => ({ id: row.id, content: row.text })) };
			},
		},
		capture: {
			async "turn.completed"(ctx) {
				await notes.save(ctx.memory.scope.key, ctx.operationId, ctx.messages);
			},
		},
		tools: (ctx) => ({
			search: defineTool({
				description: "Search the notes.",
				inputSchema: z.object({ query: z.string() }),
				execute: ({ query }) => notes.search(ctx.memory.scope.key, query),
			}),
		}),
	}),
});
```

`defineMemory` has these fields:

| Field | Required | Meaning |
| --- | --- | --- |
| `provider` | Yes | The object with the handlers below. |
| `scope` | Yes | A string, a tuple of up to 16 strings, `null`, or a function that returns one. `null` turns the slot off for the operation. |
| `namespace` | No | The domain that the scope lives in. Defaults to `memory:<slot>`, so two slots never share memory. |
| `description` | No | teve puts it before the description of each of the provider's tools. |

The `scope` and `namespace` functions get `{ agent, session: { id, auth: { current } }, channel }`, all from the session and none from the model. Every handler gets `ctx.memory.scope.key`, an opaque digest of the namespace and the scope. Partition every read and write by it.

The provider has these handlers:

| Part | When teve calls it | `ctx.messages` |
| --- | --- | --- |
| `recall["turn.started"]` | Before the turn's first model call. Required. | The messages that the turn answers. |
| `capture["turn.completed"]` | After a turn that ended with an answer, once the answer went out. | The turn's messages: what it answered, its tool calls and results, and its answer. On the Claude Code harness, what it answered and its answer. |
| `capture["compaction.requested"]` | Before a compaction rewrites the conversation. | The whole conversation that the compaction rewrites. |
| `tools(ctx)` | When the turn starts, and again for each call. | None. The tools keep the scope of `ctx.memory`. |

Each handler gets an `operationId` that stays the same when teve runs it again. Use it as an idempotency key. The handlers run in activities, with up to three attempts.

A recall returns `{ messages: [{ id?, content }] }`, `null`, or `undefined`. teve puts what each slot recalled into one user message, before the messages of the turn, for that turn's model calls. The message starts `Recalled from memory "<slot>".` The session's conversation never holds it: `getMessages` does not return it, and a compaction does not summarize it. After a compaction in the turn, the message follows the summary.

In an agent on the Claude Code harness, what the slots recalled is the first part of the turn's message to Claude Code, and it stays in Claude Code's transcript.

The model calls a tool of a slot as `<slot>__<tool>`.

A recall that fails fails the turn. A `compaction.requested` capture that fails fails the compaction, and so the turn. A `turn.completed` capture that fails is logged, and the turn stays as it ended.

A turn that failed or that a cancel stopped has no `turn.completed`, so a slot never captures its messages. The session takes its next message only after the capture of the turn before has ended.

A slot cannot have the name of a connection, and a slot's tool cannot have the name of another tool of the agent.

### Differences from eve

- eve gives every handler the whole conversation. teve gives `turn.started` and `turn.completed` the turn's messages, so that a long session does not send its conversation to an activity on every turn.
- What a turn recalls stays in eve's later model calls, and a recalled message with an `id` replaces an earlier one. teve uses what a turn recalls for that turn only. The next turn recalls again.
- eve recalls again when another caller sends a message during a turn. teve recalls once a turn.
- The scope context has teve's `agent`, the agent's name, because one agent folder can serve many agents. It has no `conversation`.
- An agent on the Claude Code harness gets no `compaction.requested`: Claude Code writes the summary of its own conversation.
- `@nautilusengineering/teve/memory` exports `defineMemory`, `defineMemoryProvider`, and the memory types under eve's names. It has no `defaultNamespace` and no `supersede`. A `namespace` function gets the scope context, not eve's `{ appRoot, node, slot }`.
- eve's default namespace has the agent and the deployment in it. teve's is `memory:<slot>`. Two agents whose slots have the same name and scope therefore share memory. To keep them apart, set `namespace: ({ agent }) => agent` or put `agent` in the scope.
- `@nautilusengineering/teve/memory/file` exports eve's `fileMemory` and `inMemory`, and `@nautilusengineering/teve/memory/scope` exports `byPrincipal`. teve has no `@nautilusengineering/teve/memory/file/vercel` and no provider packages. Outside `teve dev`, `fileMemory()` throws unless you pass `fileMemory({ backend })`. Use a backend that every worker shares.

## Events and sessions

`@nautilusengineering/teve/events` is eve's `eve/events` at the commit that teve copies eve from: the session event types, the `isTerminal` and `isCompleted` guards, `createStreamChecker`, and the session view selectors.

`@nautilusengineering/teve/sessions` exports eve's `Delivery`, `SessionReader`, `EveError`, and `PrewarmSessionResult`, and teve's `Session` and `SessionNotActiveError`. teve's `Session` differs from eve's. `send`, `respond`, `cancel`, and `clear` resolve to `{ sessionId, deliveryId }`, not to a `Delivery`. It has no `stream`, `prewarm`, or `compact`.

## Dynamic definitions

`defineDynamic` builds a part of an agent for each turn of each session. Use it when one agent serves many tenants, and each tenant has its own model, instructions, skills, or tools.

```ts
// agent/instructions/tenant.ts
import { defineDynamic, defineInstructions } from "@nautilusengineering/teve/instructions";
import { loadTenant } from "../lib/tenants";

export default defineDynamic(async (ctx) => {
	const tenant = await ctx.memo(ctx.session.id, () => loadTenant(ctx.session.name));
	return tenant ? defineInstructions({ content: tenant.instructions }) : null;
});
```

| Where | The function returns |
| --- | --- |
| `model` in `defineAgent` | A model ID or a `DynamicModelSelection` object (`{ model, modelOptions?, reasoning?, maxOutputTokens?, modelContextWindowTokens? }`). |
| `instructions.ts`, `instructions/<name>.ts` | `defineInstructions({ content, role?, cache? })`, or `null` for no text. |
| `skills/<name>.ts` | `defineSkill(...)` for a skill named `<name>`, an object of skills by name, or `null`. |
| `tools/<name>.ts` | `defineTool(...)` or `defineWorkflowTool(...)` for a tool named `<name>`, an object of tools by name, or `null`. |

Import `defineDynamic` from `teve`, or from `@nautilusengineering/teve/instructions`, `@nautilusengineering/teve/skills`, or `@nautilusengineering/teve/tools` together with the definition that the function returns.

The function receives `ctx`.

| Field | Meaning |
| --- | --- |
| `session.id` | The Temporal workflow ID of the session. |
| `session.agent` | The agent name. |
| `session.name` | The session's own name: the `session` that `sendMessage` took. |
| `session.auth.current` | The sender of the message that the turn answers, or `null`. A channel names the sender, and so does `auth` of `sendMessage`. |
| `channel` | `{ name }` for a session of a channel, or `null`. |
| `turn.id` | The ID of the turn. |
| `now` | The time at which the turn started, as a `Date`. |
| `model.id` | The model of the turn. The function of `model` does not have this field. |
| `messages()` | Returns a promise of the conversation, with the message that started the turn. |
| `memo(key, run)` | Runs `run` once for a key and returns the saved result after that. |

When cadence is omitted, the functions run at turn opening in `loadAgent`. The worker caches what it built for the turn. A tool call that reaches a cold worker runs the functions again on that worker.

The opening activity has a 30-second timeout per attempt. A step activity has a 30-second timeout per attempt and a one-minute total timeout. An invalid opted-in definition or payload limit fails the turn with its error message. Query failures and errors thrown by a callback follow the activity retry policy. Keep slow lookups in a `memo`.

A name belongs to one definition:

- A dynamic skill replaces a skill of the agent's files that has its name.
- Of two dynamic skills with one name, teve keeps the first and logs the other. The same holds for tools, and the tools of the agent's files come first.

If a function still fails after the activity retries, the turn reports `turn.error` and the session stays open.

### Explicit cadence

Set `dynamicDefinitions: "turn"` in `agent.ts` to record a definition's JSON memos in Temporal. Definitions run against the opening conversation before memory recall. They also receive `session.auth.initiator`, `channel.kind`, `channel.metadata`, `turn.input`, `turn.status`, and `stepNumber` (zero for turn cadence).

Set `dynamicDefinitions: "step"` on the native harness to evaluate dynamic definitions before each ordinary model call. The step context includes recalled memory, the results of earlier calls, and steering messages taken for that request. The initial resolution runs after memory recall. Agents with only static definitions schedule no step resolution activity.

Named channels use `channel:<name>` and their `metadata(state)` projection. The default HTTP channel uses `http`, schedules use `schedule`, and unattributed direct input uses `unknown`.

A dynamic model can return a selection such as:

```ts
defineAgent({
	dynamicDefinitions: "turn",
	model: defineDynamic(() => ({
		model: "anthropic/claude-sonnet-4.5",
		reasoning: "low",
		modelContextWindowTokens: 100_000,
		maxOutputTokens: 2_000,
	})),
});
```

The configured provider resolves the model ID. A selection can also set `modelOptions.providerOptions` and `modelOptions.promptCache`. Provider options inherit the agent's values by provider and top-level option key. A selected context window takes precedence over the agent's compaction setting and the worker's model metadata.

Each call carries the recorded tool offering. After a deploy, a pending tool call can still run if its name, schema, execution settings, output mode, and authored source file digest match. The check also covers the source's recorded memo values and, for `load_skill`, the skill catalog. A changed offering returns a tool error before execution. Failed lookups follow the tool activity's retry policy and report the lookup error if the retries run out. Values that a tool closure needs after a restart must come from the frozen context, a memo, or the deployed code.

When a deploy changes the agent revision during a turn, the next step evaluation uses the new revision and discards memos from the old revision. Definitions with turn cadence still resolve once per turn. Step callbacks use the code currently loaded by the worker.

The agent revision hashes the agent bundles, static instructions, skill content, and the project lockfile when present. It also includes `TEVE_DEPLOYMENT_REVISION` when set. A project without a lockfile must set this variable to a shared immutable release identifier.

A registry that renames a template agent in `get()` must also apply the new name in `resolve()`. Both cadences use `AgentRegistry.resolve()` for dynamic evaluation.

Step cadence cannot use `modelOptions.promptCacheKeepWarm`. The selected window determines when to compact. A separate summary model uses its own context window and the agent's base provider options. A summary reuses the existing definitions.

### Model step callbacks

`prepareStep` and `stopWhen` are teve options in `agent.ts`. Static agents can use either callback independently. Agents with dynamic definitions must also set `dynamicDefinitions`. Claude Code rejects both callbacks.

```ts
defineAgent({
	model: "anthropic/claude-sonnet-4.5",
	maxSteps: 8,
	prepareStep({ stepNumber }) {
		if (stepNumber === 7) return { toolChoice: "none" };
	},
	stopWhen({ steps }) {
		const latest = steps.at(-1);
		return latest !== undefined && latest.text.length >= 200
			&& latest.toolResults.every(({ name }) => name === "memory__save");
	},
});
```

`prepareStep` sees settings, tools, messages and prior steps. `activeTools` selects schemas. `toolChoice: "none"` keeps them but blocks calls. A forced tool must be active. Keep the structured reply tool callable. `appendMessages` adds user text for one call. Incompatible with `promptCacheKeepWarm`.

`stopWhen` receives completed step text, finish reasons, usage, and bounded tool results. It runs only at a boundary where the SDK can continue and the built-in stops allow it. A true result ends the turn with the last step's text. Structured turns and turns with a delegated reply skip this callback.

### `ctx.memo`

`memo` saves a result for a key, for one session and one file. Two files do not share results. The key decides how long the result stays:

| Key | `run` runs |
| --- | --- |
| `ctx.turn.id` | Once for a turn. |
| `ctx.session.id` | Once for a session. |
| A tenant ID | Once for each tenant that the session has. |

- The key and the result must be plain JSON.
- One run of a function uses each key once. Give two memos two keys, such as `["plan", id]` and `["flags", id]`.
- With omitted cadence, the worker keeps results in memory. A restart, another worker, or a reload can run the memo again.
- With explicit cadence, a successful evaluation retains the keys it used. Each value is limited to 128 KiB, and a session's memo bank is limited to 256 KiB. A new revision invalidates the bank. A failed evaluation leaves the previous bank intact.
- A durable memo callback receives the cancellation signal and an idempotency key. A retry before the result is recorded can repeat a lookup. Keep memo callbacks free of side effects.

### Payload limits

The worker reads frozen conversations and completed steps in query pages of up to 1 MiB. Large manifests also use pages when read from the snapshot. The opening dynamic metadata and each step activity result are capped at 512 KiB. The 8 MiB per-turn budget counts the recorded step activity results and their estimated event overhead. A turn that exceeds this budget reports an error. If the run estimate reaches 40 MiB, the session continues as new at the next idle boundary.

Continue-as-new caps the memo bank and its revision at 1.5 MiB, dropping the oldest entries first if needed.

### Differences from eve

- eve evaluates before every ordinary model call. teve requires step cadence to evaluate again after steering or a tool result.
- teve requires explicit cadence for durable memos and applies smaller storage limits. Memo lifetime is separate from provider prompt cache lifetime.
- teve adds a step number, `prepareStep`, `stopWhen`, and the selection's `maxOutputTokens`. It resolves the selected model ID with the project's provider and supports automatic compaction only.
- eve has dynamic connections and dynamic subagents. teve has neither.
- eve's `ctx` also has `view`, `conversation`, `getSandbox()`, a channel continuation token, and `isChannel`. teve's `ctx.session.name` is its own.
- eve's `defineInstructions` takes `role: "user"`. teve refuses it.
- eve installs the `files` of a dynamic skill in the sandbox. teve refuses `files`.

## ChatGPT subscription models

`chatgptSubscriptionModel` from `@nautilusengineering/teve/models/chatgpt` is an AI SDK language model that a ChatGPT plan pays for. It sends each call to the address that the Codex CLI uses, `https://chatgpt.com/backend-api/codex/responses`. OpenAI does not document that address, so it can change without notice. The agent stays on teve's own loop.

eve has the same model as `chatgpt()` from `eve/models/openai`, for local development only: `eve deploy` refuses an agent on it. teve takes the token from the worker, so a worker can keep each person's sign-in and choose one for each call.

A worker serves the model through `models`:

```ts
import { chatgptAccountId, chatgptSubscriptionModel } from "@nautilusengineering/teve/models/chatgpt";

createTeveWorker({
	root,
	connection,
	models: (id) =>
		id.startsWith("chatgpt/")
			? chatgptSubscriptionModel({
					model: id.slice("chatgpt/".length),
					getToken: async ({ reason }) => {
						const access = await accessToken({ refresh: reason === "rejected" });
						return { token: access, accountId: chatgptAccountId(access) };
					},
				})
			: undefined,
	contextWindow: (id) => (id.startsWith("chatgpt/") ? 272_000 : undefined),
});
```

`models` returns a language model for an ID of the worker's own. Every other ID goes to the `provider`, or to the AI Gateway. `contextWindow` returns a model's context window, by which a session compacts. For an ID that it returns nothing for, a worker with no `provider` reads the AI Gateway's list.

| Option | Meaning |
| --- | --- |
| `model` | A model of the Codex backend by its bare name, such as `gpt-6.2-sol`. The account decides which models it has. |
| `getToken({ reason, rejected? })` | Returns `{ token, accountId? }` for a request. With `reason: "rejected"`, the backend answered 401 to the token in `rejected`. Return a refreshed token, and teve sends the request once more. |
| `serviceTier` | `"priority"` (ChatGPT calls it Fast) or `"ultrafast"`, for a model that has the tier. A call's own `providerOptions.openai.serviceTier` wins. |
| `onResponse({ status, headers })` | Called with each response. The `x-codex-*` headers carry the plan's limits, such as `x-codex-primary-used-percent` and `x-codex-primary-reset-at`. |
| `originator`, `endpoint`, `fetch` | The `originator` header (default `teve`), another address, and another `fetch`. |

What teve changes in each request, as eve does:

- The system messages become the `instructions` field.
- `store` is `false`, no input item has an `id`, and `include` has `reasoning.encrypted_content`. The AI SDK carries the reasoning of a turn in the messages.
- `maxOutputTokens` is removed. The backend refuses it.
- The prompt cache key is also the `session-id` header.

The backend only streams. For a call that asks for no stream, such as the summary of a compaction, teve asks for a stream, reads it to its end, and returns the response of the last event.

A refresh token of a ChatGPT sign-in is replaced at each refresh. Keep one sign-in for the worker, apart from the sign-in of a Codex CLI, and save the new pair before you use it.

## Claude Code harness

Explicit turn cadence uses the tool and instruction manifest recorded at turn opening, including on activity retry. Claude Code accepts a dynamic model ID or a selection with only `model`. It rejects step cadence and dynamic selection settings for reasoning, provider options, prompt cache, context window, or output tokens.

A harness is the loop around a model: its prompts, its tools, and how it manages context. The word is Vercel's. teve's own loop on the AI SDK runs an agent's turns by default. An agent with `harness: "claude-code"` runs its turns in [Claude Code](https://code.claude.com), through the Claude Agent SDK.

```ts
// agent/agent.ts
import { defineAgent } from "@nautilusengineering/teve";

export default defineAgent({ model: "claude-opus-5-5", harness: "claude-code" });
```

The rest of the agent directory keeps its meaning. One project can have agents on both loops, and one worker serves them all. `teve dev` and `teve start` print `on claude-code` after the model of such an agent.

### Set up the worker

1. Install the Agent SDK at the version that teve names.

	```bash
	pnpm add @anthropic-ai/claude-agent-sdk@0.3.328
	```

	The package carries the Claude Code binary. teve reads Claude Code's transcript, and the shape of the transcript changes between releases. A turn therefore fails with any other version of the package, and the error names the version to install.

2. Set one credential in the worker's environment.

	| Variable | Meaning |
	| --- | --- |
	| `CLAUDE_CODE_OAUTH_TOKEN` | A sign-in to a Claude plan. `claude setup-token` prints the token. The agent's turns then draw from the plan's limits. |
	| `ANTHROPIC_API_KEY` | A key of the Claude API. `ANTHROPIC_AUTH_TOKEN` works in its place. |

	When both are set, teve gives Claude Code the plan token and not the key. A turn fails when neither is set.

Anthropic's [terms for Claude Code](https://code.claude.com/docs/en/legal-and-compliance) cover a plan token for a person's own use of Claude Code. They do not let a product collect the tokens of its users, and they do not let one person's plan serve other people. Use an API key for an agent that serves other people.

### What Claude Code gets

| Part of the agent | What Claude Code gets |
| --- | --- |
| `model` | The model ID. Claude Code resolves it, and the `provider` of the project config does not apply. A Gateway ID of a Claude model, such as `anthropic/claude-sonnet-4.5`, becomes `claude-sonnet-4-5`. |
| Instructions | The text, after Claude Code's own system prompt. |
| Tools, skills, and connections | An MCP server named `teve`, inside the worker. The model calls a tool as `mcp__teve__<name>`, and it reads each tool's own JSON Schema. |
| `maxSteps` | The most model calls of one turn. A turn that reaches it ends with what the model said last. |
| `modelOptions.providerOptions.anthropic.effort` | The effort: `low`, `medium`, `high`, `xhigh`, or `max`. Without it, Claude Code uses its default, which was `medium` for `claude-opus-5-5` on Agent SDK 0.3.328. Another value is ignored. |
| Claude Code's own tools | None: no Bash, no file tools, no web tools, and no subagents. |
| Settings, `CLAUDE.md`, and memory | None of the machine's. Each turn has a home directory of its own, which teve deletes. |
| Environment | The credential, `ANTHROPIC_BASE_URL`, `ANTHROPIC_CUSTOM_HEADERS`, `HTTPS_PROXY`, `HTTP_PROXY`, `NO_PROXY`, `NODE_EXTRA_CA_CERTS`, and `PATH`. Nothing else of the worker's environment. |

The session runs a tool call as it does for teve's own loop: an activity for a tool of the agent, the session's sandbox for a sandbox tool, a timer for `sleep`, and a wait for `ask_question`. It publishes the same `tool.call`, `tool.result`, and `tool.error` events. A call of `no_reply` ends the turn with no answer.

Each turn that runs is one Claude Code process in the worker. Anthropic's [hosting guide](https://code.claude.com/docs/en/agent-sdk/hosting) names 1 GiB of RAM and one CPU for each process as a starting point.

### Choose the credential of each turn

By default every turn uses the credential in the worker's environment. A worker that serves several Claude plans passes `claudeCredentials` to `createTeveWorker`:

```ts
createTeveWorker({
	root,
	connection,
	claudeCredentials: {
		pick: async ({ agent, sessionId, turnId, model, attempt }) => ({ id: "plan-a", token: process.env.PLAN_A_TOKEN! }),
		report: (report) => saveLimits(report.credentialId, report.windows),
	},
});
```

| Member | Meaning |
| --- | --- |
| `pick(request)` | Returns the credential of the turn, or `undefined` for the worker's environment. `{ id, token }` is a plan token. `{ id, api: { key?, authToken?, baseUrl? } }` is a credential of the Claude API, and the API account pays for the turn. `attempt` starts at 1. |
| `report(report)` | Receives what Claude Code reported about the plan's limits during a turn: `status`, and `windows` by name, such as `five_hour` and `seven_day`. Each window has `utilization` from 0 to 1, `resetsAt` in milliseconds, and `status`. A failure of `report` is logged and ignored. |

When the plan of a picked credential refuses a turn because of a limit, the turn's activity fails with the type `ClaudeCodeLimit`, and Temporal starts it again. `pick` then gets the next `attempt`, and the new attempt resumes the conversation. Return another credential there.

A picked credential replaces every credential of the worker's environment for that turn. With an API credential, the turn has no plan token, even when the worker has `CLAUDE_CODE_OAUTH_TOKEN`. `baseUrl` sends the turn to another address that speaks the Claude API, such as the AI Gateway:

```ts
pick: async () => ({ id: "gateway", api: { authToken: process.env.AI_GATEWAY_API_KEY!, baseUrl: "https://ai-gateway.vercel.sh" } }),
```

`checkClaudeCredential(token)` from `@nautilusengineering/teve/worker` sends one short request with a token, on `claude-haiku-5-5`. It returns `{ ok, error?, status?, windows }`. A token from `claude setup-token` cannot read the plan's usage by itself, so a request is the only way to see the limits. Claude Code reports a window only when the plan's servers send it, so a check often has `seven_day` and no `five_hour`.

### When a worker stops

One activity runs a whole turn. When the worker or the Claude Code process stops, Temporal starts the activity again, on any worker, for up to three attempts. Claude Code then resumes the conversation from the transcript that the session holds.

The model reads a note that says how each tool call ended that had no result yet:

- **Completed.** The session ran the call. The note has the result.
- **Failed.** The session ran the call. The note has the error.
- **Not started.** The worker stopped before the session heard of the call. The model can call the tool again.

The session runs each call of the model once. A call that still runs when the next attempt starts finishes first, and the note then has its result. An attempt that still runs when the next one starts gets nothing more from the session.

A message that the stopped Claude Code held, and that the model had not read, goes to the next attempt with the outcome of that attempt's next tool call.

When every attempt fails, the turn fails with a `turn.error`. The session then stops a call of the turn that still runs, and it withdraws a question that the turn asked.

### The summary of a long conversation

A session ends a long conversation in Claude Code with a summary, and continues it in a new conversation there. Two things make a conversation long.

- **The model's context is nearly full.** After each turn, the session reads how many input tokens the turn's last model call had, with the tokens that the model read from the cache and wrote to it. When the count reaches `compaction.threshold` of the model's context window, the turn asks for a summary. The threshold and the window are those of [Compaction](#compaction): the default threshold is 0.9, the worker looks the window up in the AI Gateway's list of models, `compaction.contextWindow` sets it, and the session takes 100,000 tokens when nobody knows it. `compaction.model` does not apply, because Claude Code writes the summary. With `compaction: false`, the model's context starts no summary. Claude Code still compacts a conversation for the model by itself when its own limit is nearer.
- **The transcript is long.** Claude Code keeps every line of the conversation in its transcript, and the session holds that transcript and carries it to its next run. The turn that takes the transcript to 1 MB asks for a summary, whatever the model's context holds. On a worker with [External Storage](#session-state-over-2-mb), the limit is 8 MB.

The turn asks Claude Code for the summary before it ends. The session then starts a new conversation in Claude Code. The model reads `Summary of our conversation so far:` and the summary before the next message. The turn publishes `context.started` and `context.settled`, as a [compaction](#compaction) does, and the summary's text does not go to the session's stream. `inputTokens` of `context.started` is the count that Claude Code reported for the turn's last model call. When Claude Code reported none, it is an estimate: a quarter of the transcript's bytes. `getMessages` then returns the summary and the messages after it. A summary at the end of a turn covers that turn, and the turn's messages and answer stay after the summary, so the person who wrote still sees the answer. The model of the new conversation reads only the summary.

When the request for a summary fails, the turn still ends with its answer, and the conversation stays as it was. After a full context, the next turn runs in the same conversation and asks again before it ends. After a long transcript, the next turn asks for the summary before it starts. When that request fails too, the turn fails with a `turn.error`.

A session that was open when its worker got this behavior keeps the earlier one until it continues as a new workflow run: a summary at 1 MB of transcript, and none for the model's context.

### Differences from teve's own loop

- **A message joins a turn with the result of a tool call.** The session gives Claude Code the message with the outcome of the turn's next tool call. Claude Code adds the message after the results of that model call's tools, in a note that says the person sent it while the model worked. In teve's own loop, the message is a user message. As in teve's own loop, the message ends a `sleep` and withdraws a question until the model has read it, and a turn whose model calls no further tool ends without it.
- **Claude Code can answer a message after the turn's answer.** Claude Code takes a message into a turn only after the tool calls of a model call. When the turn ends in Claude Code while Claude Code still holds the message, for example at `maxSteps`, Claude Code answers the message next. It answers several such messages together. The step limit starts again for that answer. The session's turn then ends with it, and the answer before it is in the session's stream and not in `getMessages`.
- **A turn that fails keeps no message.** When Claude Code ends a turn with an error while it holds a message, the message starts the next turn.
- **A session keeps the instructions of its first turn.** Claude Code records the system prompt of a conversation and sends the record with every model call. A change to the instructions reaches a session after its next summary, and it reaches new sessions at once.
- **A session keeps the harness of its first turn.** A change to `harness` applies to new sessions.
- **The tool calls of one turn run one after another.**
- **A file reaches the model only from a web address.** The model reads a PNG, JPEG, GIF, or WebP image and a PDF from an `http:` or `https:` URL that Anthropic can read. For any other file, and for a file that a channel holds, the model reads a note with the file's name and type.
- **A tool result of more than 200,000 characters is cut.** A note tells the model how many characters are missing.
- **teve places no cache breakpoints.** Claude Code caches its prompts by itself, so [`modelOptions.promptCache`](#prompt-caching) and `modelOptions.promptCacheKeepWarm` have no effect.
- **`getMessages` returns the messages, the tool calls with their results, and the answers.** The text that the model wrote between two tool calls is in the session's stream and in Claude Code's transcript, and not in `getMessages`.

### Differences from durable-harness

teve's harness is adapted from Vercel's [durable-harness](https://github.com/vercel-labs/durable-harness), which runs Claude Code on Vercel Workflow.

- durable-harness runs Claude Code in a Vercel Sandbox, and it can turn on Claude Code's own tools there. teve runs Claude Code in the worker with none of its own tools, and the agent's sandbox tools reach the session's sandbox from the worker.
- durable-harness sends each model call through a proxy that adds an AI Gateway credential. teve gives Claude Code its credential, so the turns can draw from a Claude plan.
- durable-harness keeps a session's log in a Workflow SDK World. teve keeps the log in the session workflow.
- durable-harness gives Claude Code a message when the message arrives. teve gives Claude Code the message with the outcome of the turn's next tool call. In both, the model reads the message after a tool call.

## Sandbox

A sandbox is a shell and a file system that belong to one session. An agent has a sandbox when its directory has `sandbox.ts`, `sandbox/sandbox.ts`, or a `sandbox/` directory. teve does not load an agent that has both `sandbox.ts` and a `sandbox/` directory.

The sandbox file default-exports `defineSandbox(...)` and exports the `environment` that the function opens:

```ts
import { DefaultSandbox, defineSandbox } from "@nautilusengineering/teve/sandbox";

export const environment = DefaultSandbox.environment();

export default defineSandbox(() => environment.open());
```

An agent with a `sandbox/` directory and no sandbox file uses `DefaultSandbox.environment()`.

### Providers

| Provider | Import from | Where commands run |
| --- | --- | --- |
| `DefaultSandbox` | `@nautilusengineering/teve/sandbox` | Vercel Sandbox when the `VERCEL` variable is set. Otherwise Docker when a Docker daemon answers. Otherwise just-bash under `teve dev`. Otherwise the first sandbox call fails. |
| `DockerSandbox` | `@nautilusengineering/teve/sandbox/docker` | A container on the worker's Docker daemon. The default image is `ghcr.io/vercel/eve`. |
| `VercelSandbox` | `@nautilusengineering/teve/sandbox/vercel` | A Vercel Sandbox. |
| `BoatSandbox` | `@nautilusengineering/teve/sandbox/boat` | A persistent Ubuntu VM on [Boat](https://boat.dev) with a live X11 desktop and computer-use tools. |
| `JustBashSandbox` | `@nautilusengineering/teve/sandbox/just-bash` | A shell and a file system inside the worker process. It has no process isolation. |

`defineSandboxProvider` from `@nautilusengineering/teve/sandbox/provider` defines a provider of your own.

The providers and their options are eve's. [eve's sandbox documentation](https://eve.dev/docs/sandbox) describes the options of `environment()` and `open()`, such as `image`, `prepare`, `idleTimeoutMs`, and `networkPolicy`.

### Tools

An agent with a sandbox has these tools. A file in `tools/` with the same name replaces the tool. [Tools from eve](#tools-from-eve) lists `glob` and `grep`, which an agent adds with a file.

| Tool | Input | What it does |
| --- | --- | --- |
| `bash` | `command`, `timeout?` | Runs a shell command in `/workspace`. It waits 60 seconds, or `timeout` seconds from 1 to 120. A command that runs longer continues in the background. A command that exits with an error is an error result that ends with `[exit code: N]`. |
| `read_file` | `filePath`, `offset?`, `limit?` | Returns up to 2,000 lines of a file, each with its line number. |
| `write_file` | `filePath`, `content` | Writes a whole file. It refuses an existing file that the model has not read, or that changed after the model read it. |
| `edit_file` | `path`, `edits` | Replaces exact text in a file. Each `oldText` must match one place in the file. |

A tool of your own reaches the sandbox with `ctx.getSandbox()`:

```ts
const sandbox = await ctx.getSandbox();
const result = await sandbox.run({ command: "npm test" });
return { passed: result.exitCode === 0, output: result.stdout };
```

The sandbox has `run`, `spawn`, `readTextFile`, `readBinaryFile`, `writeTextFile`, `writeBinaryFile`, `writeFiles`, `removePath`, and `resolvePath`. `stop()` releases the sandbox's compute and keeps its files. `delete()` deletes the sandbox.

### Life of a sandbox

| Event | What teve does |
| --- | --- |
| `teve start` begins | Builds each agent's template: the provider's base image or file system, the files in `sandbox/workspace/`, the skill directories, and the `prepare` function of the environment. |
| `teve dev` begins | Nothing. teve builds a template when a session first needs it. |
| A tool first calls for the sandbox in a session | Creates the session's sandbox from the template. |
| A later tool call, in any turn | Reaches the same sandbox, and resumes it if it is stopped. |
| The session is idle for `idleTimeoutMs` | Stops the sandbox and keeps its files. See [Idle stop](#idle-stop). |
| The sandbox no longer exists | Creates a new sandbox from the template. The files of the old sandbox are gone. |
| The session ends | Deletes the sandbox. |

A new sandbox has the files of `sandbox/workspace/` in `/workspace`. It has a copy of each skill directory, `skills/<name>/`, in `$HOME/.agents/skills/<name>/`.

The Docker and just-bash providers keep templates and session files in `.teve/sandbox-cache/` in the project root.

### Build the template again

teve builds a template once for each version of the agent's sandbox files: the sandbox file's own source, the options of its environment, and the files of `sandbox/workspace/` and the skill directories. As in eve, a file that the sandbox file imports does not count. A change to a `prepare` function that the sandbox file imports therefore builds no new template. A template keeps what its `prepare` function installed, such as a clone of a repository, until those files change. To build the template again while the worker runs, call `refreshTemplate` on the agent's sandbox:

```ts
// `version` names the state that `prepare` installs: a commit, a hash, or a date.
await registry.get("coder").sandbox?.refreshTemplate(version);
```

| When | What happens |
| --- | --- |
| The build runs | New sandboxes start from the earlier template. |
| The build ends | New sandboxes start from the new template. |
| The build fails | The call rejects, and the earlier template stays in use. |
| A call has the version of an earlier call | teve builds nothing. |

- A sandbox that exists keeps its files. Only a new sandbox starts from the new template.
- teve does not delete the earlier template. The provider's own expiry applies to it.
- Until the first `refreshTemplate` call of a worker ends, new sandboxes wait for it. They do not start from the template with no version, so a worker that starts builds one template and not two.
- `version` can be a promise, so a worker can make its first call before it has read the version.
- When the first call fails, new sandboxes start from the template with no version, and teve builds it when no worker did. A worker that does not call `refreshTemplate` uses that template too.

#### Bring the template up to date

A build from nothing runs everything that `prepare` installs. To change only what is new, pass `refreshTemplate` an environment that starts from the template in use:

```ts
import { VercelSandbox } from "@nautilusengineering/teve/sandbox/vercel";

const sandbox = registry.get("coder").sandbox;
const { snapshotId } = (await sandbox.prepare()) as { snapshotId: string };
const update = VercelSandbox.environment({
  source: { type: "snapshot", snapshotId },
  prepare: async (sandbox) => {
    await sandbox.run({ command: "git pull && npm ci", workingDirectory: "repo" });
  },
});
await sandbox.refreshTemplate(version, { environment: update });
```

- The `prepare` function of that environment runs. The agent's own `prepare` function does not.
- The result is the agent's template of `version`. A later `refreshTemplate(version)` with no environment builds nothing, also in a worker that starts later.
- teve writes the workspace and skill files into the template, as in every build.
- The environment must be of the provider that the agent's sandbox uses. Give it the options of the agent's environment that a build needs, such as `resources`.
- A change to the agent's sandbox files still builds the template from nothing, with the agent's own environment.
- Before the first build of a worker, teve makes the agent's own provider look for its template with no version, and build that template when no worker did.

### Idle stop

teve stops a session's sandbox when the session has been idle for the `idleTimeoutMs` of the environment. A session is idle when no turn runs and no message waits. A stop ends the processes in the sandbox and keeps its files. The next tool call that uses the sandbox resumes it.

| `idleTimeoutMs` | Result |
| --- | --- |
| Omitted | The sandbox stops 5 minutes after the session goes idle. |
| A number of milliseconds | The sandbox stops that long after the session goes idle. |
| `0` | The sandbox stops when the turn ends, unless a message already waits. |
| `false` | teve never stops the sandbox. The provider's own timeout applies. |

```ts
export const environment = DockerSandbox.environment({ idleTimeoutMs: 60_000 });
```

- A message that arrives before the time is over cancels the stop. The time starts again when the next turn ends.
- `DockerSandbox` and `VercelSandbox` stop idle sandboxes. `DefaultSandbox.environment()` takes `idleTimeoutMs` at its top level. `JustBashSandbox` has no compute to stop. A provider of your own stops idle sandboxes when it has an `onSessionIdle()` method.
- The stop ends a command that `bash` left in the background. It also ends a process that the sandbox file started, such as a local server, and a resume does not start that process again. Start the process from the tool that needs it, or set `idleTimeoutMs: false`.
- teve asks the provider once, and gives it 120 seconds. If the stop fails, the worker's log has a warning and the provider's own timeout applies.
- A message that arrives during the stop waits until the stop ends.
- A session whose `sessionTimeout` is not longer than `idleTimeoutMs` ends first, and the end deletes the sandbox.
- A Vercel Sandbox also has a timeout of its own, 30 minutes by default. teve extends that timeout while a command or a file transfer runs.

### Boat persistent machines and computer use

`BoatSandbox` from `@nautilusengineering/teve/sandbox/boat` uses Boat's Public API v1. Set `BOAT_API_KEY` to authenticate. When you create a sandbox without a named Boat `environment`, `noEnv` defaults to `true` and Boat withholds account secrets from the sandbox. The default `workspaceRoot` is `/home/user/workspace`.

The options you pass to `environment.open()` select the sandbox and its lifecycle defaults.

| Mode | Option | Sandbox | `onIdle` | `onEnd` | `onDelete` |
| --- | --- | --- | --- | --- | --- |
| Session sandbox | Omit `machineKey` and `sandboxId`. | One sandbox per session. | `"stop"` | `"delete"` | `"delete"` |
| Persistent machine | Pass `machineKey`, such as an agent or operator ID. | All sessions and threads with the same key share the machine. | `"keep"` | `"keep"` | `"detach"` |
| Attached machine | Pass a `sandboxId` that starts with `bx_`. | `BoatSandbox` wakes an existing machine on demand. | `"keep"` | `"keep"` | `"detach"` |

Boat stops and archives a sandbox `ttlSeconds` after the create or the last resume, and keeps its disk and browser sessions. The default is `3600` seconds. For a session sandbox used by a keyed `invokeTool` call, `BoatSandbox` sends `3600` in place of `ttlSeconds: null` on create and resume. You can set a finite TTL or omit it. Boat deletes the snapshot data of a sandbox after 14 consecutive days in the stopped state.

Every worker resolves a `machineKey` to the same machine.

- If you set `binding` on `BoatSandbox.environment()`, the store's atomic `claim` selects the machine. The store provides `get`, `claim`, and `release`. You can implement the store with a database table that has a unique key. A worker that resumes a session reads the store from the environment because it has no `open()` options.
- If you omit `binding`, `BoatSandbox` derives an `Idempotency-Key` from `matchLabels` or from `teve.machine` and `teve.namespace`. Workers that start at the same time get one sandbox. A later worker looks up the machine by its labels and uses the oldest match. During a deploy, two workers can send the same key with different create options. Boat refuses the later request. The later worker then looks for the machine by its labels for up to 15 seconds before it creates one under the next key.

For a session sandbox, `BoatSandbox` uses the same create process with a key derived from the session ID.

```ts
import { defineSandbox } from "@nautilusengineering/teve/sandbox";
import { BoatSandbox } from "@nautilusengineering/teve/sandbox/boat";

export const environment = BoatSandbox.environment({
  ttlSeconds: 3600,
  idleTimeoutMs: false,
  binding: myMachineStore,
});

export default defineSandbox(({ session }) =>
  environment.open({
    machineKey: agentIdFrom(session.id),
    matchLabels: { agent: agentIdFrom(session.id), source: "my-app" },
  }),
);
```

#### What a session can do to a persistent machine

The sessions of one `machineKey` share one desktop, so no session can delete the machine.

- `sandbox.delete()` and the end of a session leave the machine as it is.
- `machineKey` with `onEnd: "delete"` or `onDelete: "delete"` fails the first sandbox call.
- `"stop"` archives the machine. The next session wakes it.
- `resetPersistentBoatMachine(client, { key, binding, matchLabels })` deletes the machine with its disk, its snapshots, and its signed-in sessions. Call it from code that has checked that the caller owns the machine, such as an admin route. The next session creates a new machine.

A machine keeps its binding while Boat can still run it. `BoatSandbox` resumes a stopped machine, and it also resumes a machine in Boat's `error` state. Boat brings that machine back from its newest snapshot, so files written after the snapshot are lost. If the resume does not bring the machine back, the sandbox call fails with a `BoatError` whose `code` is `sandbox_error`. The machine and its binding stay.

Boat deletes the snapshot data of a machine that stayed stopped for 14 days, and that machine can never resume. `BoatSandbox` treats that machine as gone. It releases the binding, and the next session creates a new machine. Boat still lists the old machine, and `BoatSandbox` does not delete it.

#### Who can open the desktop

A persistent machine holds signed-in sessions, so `visibility` defaults to `"private"` for `machineKey` and for `sandboxId`. In a Boat organization, only the creator of a private sandbox can use it.

- `BoatSandbox` creates a new `machineKey` machine private.
- `BoatSandbox` makes a shared `machineKey` machine private before a session uses it. If Boat refuses, the sandbox call fails with a `BoatError` whose `code` is `sandbox_shared`.
- A shared `sandboxId` fails with the same error, and `BoatSandbox` does not change it.

With `visibility: "shared"`, every member of the organization can use the machine. A session sandbox takes the organization's default.

#### Commands, cancellation, and images

- A command with a timeout above 30 seconds runs as a detached Boat process. The Cua tools `run_steps`, `run_script`, and `type_text` always do. When the timeout passes or the turn is cancelled, `BoatSandbox` stops the process and every process it started. A Cua call that times out fails with the `code` `cua_driver_timeout`, and the desktop can be partly changed.
- Cua Driver cannot cancel a call in progress, and its daemon keeps working after its CLI stops. When `BoatSandbox` stops or loses a `run_steps`, `run_script`, or `type_text` call, it restarts `cua-driver.service` to end the steps that the daemon holds. The restart drops the daemon's snapshots and element tokens, so read the window state again. If the restart fails, the error says so, and the daemon can run a `run_steps` batch for up to 60 more seconds.
- A single Cua action that times out gets no restart. The daemon can still finish that action.
- The sandbox ends the CLI of `run_steps`, `run_script`, and `type_text` with `timeout`, 5 seconds after the call's timeout. That limit holds when `BoatSandbox` never received the ID of the process and cannot stop it.
- Boat ends a command of 30 seconds or less at its timeout. A cancelled turn does not end that command sooner.
- A command succeeds only when Boat reports the exit code `0`. When Boat loses a command, a sandbox call fails with the `code` `command_status_unknown`, and a command that the `bash` tool started exits with `1`. A lost command can still run, so `BoatSandbox` sends it a stop.
- Every Cua call passes `--screenshot-out-file`, so the CLI writes an image to a file in the sandbox and not to the command output. `BoatSandbox` also removes inline image data from a result, and returns the image as a screenshot.
- `readFile` on a path outside `/home/user` and `/tmp` reads through command output, which Boat caps at 8 MiB. A read that comes back short fails.
- `env` on `environment.open()` applies only when that call creates the sandbox. Boat keeps those variables with the sandbox.

#### The session and its tools

A live `BoatSandboxSession` exposes `sandboxId`, `machineKey`, and `persistent`. Its methods include `getInfo()`, `hostPort()`, `getNetworkPolicy()`, `setNetworkPolicy()`, `saveSnapshot()`, and `fork()`.

`getDesktopUrl()` creates a live noVNC URL for human takeover. The URL contains a secret. Keep it out of logs and persistent storage.

`cua` talks to Boat's preinstalled `cua-driver` daemon over `/run/ascii-cua/driver.sock`. `computer` exposes high-level desktop actions. With the default `computerBackend: "auto"`, it uses `cua-driver` when the daemon runs and falls back to X11. You can set `computerBackend` to `"cua-driver"` or `"x11"` to select a backend.

`@nautilusengineering/teve/sandbox/boat` exports two sets of tools.

- `createBoatCuaTools()` and `boatCuaTools` provide the native Cua Driver tools. `BOAT_CUA_INSTRUCTIONS` provides their system instructions. The tools are `cua_status`, `cua_list_tools`, `cua_describe`, `cua_list_apps`, `cua_list_windows`, `cua_get_window_state`, `cua_get_desktop_state`, `cua_get_browser_state`, `cua_browser_navigate`, `cua_browser_click`, `cua_browser_type`, `cua_click`, `cua_type_text`, `cua_run_steps`, `cua_verify_state`, and `cua_call`.
- `createBoatComputerTools()` and `boatComputerTools` provide the classic desktop tools. `BOAT_COMPUTER_INSTRUCTIONS` provides their system instructions. The tools are `computer_screenshot`, `computer_get_screen_size`, `computer_click`, `computer_move`, `computer_drag`, `computer_type`, `computer_key`, `computer_scroll`, `computer_open_url`, `computer_list_windows`, `computer_focus_window`, `computer_read_clipboard`, and `computer_write_clipboard`.

The Cua Driver tools pass arguments through `stdin` to avoid shell interpolation. A stable `session` label other than `default` keeps accessibility `element_token` values and browser `target_id`, `tab_id`, and `ref` bindings valid across calls. teve's `toolArtifacts` pipeline sends images from `--screenshot-out-file` to vision-capable models and redacts raw base64 from workflow history.

For an agent with a Boat `sandbox.ts`, add one file per tool in `tools/`. teve uses the filename as the tool name and loads the default export. For example, `tools/cua_click.ts` exposes `cua_click`.

```ts
export { cuaClick as default } from "@nautilusengineering/teve/sandbox/boat";
```

`tools/cua_get_window_state.ts` exposes `cua_get_window_state`.

```ts
export { cuaGetWindowState as default } from "@nautilusengineering/teve/sandbox/boat";
```

Add the other Cua tools the same way. Put `BOAT_CUA_INSTRUCTIONS` in `instructions/boat.ts` to add it to the agent's system prompt alongside any existing root instructions.

```ts
import { defineInstructions } from "@nautilusengineering/teve/instructions";
import { BOAT_CUA_INSTRUCTIONS } from "@nautilusengineering/teve/sandbox/boat";

export default defineInstructions({ content: BOAT_CUA_INSTRUCTIONS });
```

`prepare` and `refreshTemplate` store templates as Boat Saved Snapshots.

### Differences from eve

- eve gives every agent a sandbox. teve gives a sandbox only to an agent with a sandbox file or a `sandbox/` directory.
- eve records that a sandbox runs after every tool call. teve records it only when the tool call returns. If a tool of your own opens the sandbox and then throws, and no other call of the session recorded the sandbox, teve does not stop that sandbox when the session is idle.
- `read_file` returns images and PDFs when the worker has an artifact store, and metadata without one.
- Delegated children have independent sandboxes.
- eve builds a template only in `eve build`. teve can also build it again while the worker runs, from nothing or from the template in use. See [Build the template again](#build-the-template-again).
- teve adds `BoatSandbox` and its tools. eve has no Boat provider.
- With `machineKey` or `sandboxId`, `BoatSandbox` takes the machine's identity from the `open()` options. eve's provider contract takes it from the session ID.
- In eve's provider contract, the end of a session and `sandbox.delete()` delete the session's sandbox. `BoatSandbox` keeps a `machineKey` machine in both cases. It also keeps an attached `sandboxId` unless you set `onEnd: "delete"` or `onDelete: "delete"` for it.

## Deploy

`teve deploy` deploys the worker to Vercel production as a [Daemon](https://vercel.com/docs/daemons) named `teve`. It does these things in order:

1. Loads every agent. It stops when an agent does not load.
2. Writes each of the files below that the project does not have.
3. Prints the variables that the worker reads.
4. Runs `vercel deploy --prod`. It uses the `vercel` in the project's `node_modules/.bin` when the project has one, and the `vercel` on your `PATH` otherwise.

| File | Content | teve writes it when |
| --- | --- | --- |
| `Dockerfile.teve` | Installs the system certificates and the project on `node:24-slim`, with pnpm or npm, and runs `teve start`. The Temporal client reads the system certificates to verify the server. | The file does not exist. |
| `.dockerignore` | `node_modules`, `.teve`, `.vercel`, `.git`, and `.env*`. | The file does not exist. |
| `vercel.json` | A daemon named `teve` with the root `.`, the entrypoint `Dockerfile.teve`, and one instance in `iad1`. | `vercel.json` has no daemon named `teve`. |

teve keeps your changes to the three files. To run more instances or to use another region, change `instances` in `vercel.json`. [Vercel's daemon configuration reference](https://vercel.com/docs/daemons/config-reference) lists the other fields.

The worker reads these variables from the Production environment of the Vercel project:

- `TEMPORAL_API_KEY`, for the namespace in `temporal`. A project with no `temporal` field needs `TEMPORAL_ADDRESS`, `TEMPORAL_NAMESPACE`, and the credentials.
- `AI_GATEWAY_API_KEY`, or the key of the provider in `teve.config.ts`. The AI Gateway provider cannot sign in with the Vercel project's own token on a Daemon. The provider reads that token from a variable, and a Daemon receives the token in a file.
- `CLAUDE_CODE_OAUTH_TOKEN` or `ANTHROPIC_API_KEY`, for a project with an agent on the [Claude Code harness](#claude-code-harness). No deploy has run with such an agent.

Vercel's limits for a Daemon apply to the worker:

- A Daemon accepts no inbound traffic, so no platform can reach the project's channel routes. `teve deploy` prints a warning for a project with a channel.
- A Daemon runs only in the production environment. A preview deployment has no worker.
- Vercel runs the number of instances in `vercel.json`. It does not add instances under load.
- The image build runs the install command, so it must be able to download every dependency. It has no credentials for a private Git repo.

### Differences from eve

- eve deploys to Vercel Functions, and Vercel Workflow stores the sessions. teve deploys one container that polls Temporal, and Temporal stores the sessions.
- `eve deploy` links the directory to a Vercel project and sets up the AI Gateway credentials. `teve deploy` leaves the link to the Vercel CLI and sets no variables. teve has no `link` command.
- `eve deploy` takes `--project`, `--team`, and `--non-interactive`. `teve deploy` takes only `--yes`.
- A deployed eve agent serves its channels and its session routes over HTTP. A deployed teve worker serves no route. `teve chat --remote` reaches it through Temporal, where eve has `eve remote connect --url`.

## Project config

`teve.config.ts` in the project root is optional. It default-exports `defineConfig({ ... })`.

| Field | Default | Meaning |
| --- | --- | --- |
| `provider` | The AI Gateway | The AI SDK provider that resolves each agent's `model`. |
| `taskQueue` | `"teve"` | The Temporal task queue for the worker and its sessions. |
| `temporal` | None | A Temporal Cloud namespace, written `<namespace>.<account>`. `teve start` and `teve chat --remote` connect to `<namespace>.<account>.tmprl.cloud:7233`. `teve dev` ignores the field. |

This config calls Anthropic directly, so `model` is an Anthropic model ID such as `claude-opus-5-5`:

```ts
import { anthropic } from "@ai-sdk/anthropic";
import { defineConfig } from "@nautilusengineering/teve";

export default defineConfig({ provider: anthropic });
```

This config names the Temporal Cloud namespace that the worker serves. The credentials stay in the environment, in `TEMPORAL_API_KEY`, or in the `TEMPORAL_TLS_*` variables for a namespace that uses mTLS:

```ts
import { defineConfig } from "@nautilusengineering/teve";

export default defineConfig({ temporal: "my-agents.a1b2c" });
```

A change to `teve.config.ts` applies after you restart teve.

## Commands

| Command | What it does |
| --- | --- |
| `teve init <directory>` | Creates a project with a starter agent in the directory, or adds teve to the project there. See [`teve init`](#teve-init). |
| `teve dev` | Serves the agents, their channel routes, the [HTTP channel](#which-agent-has-the-channel) of the chat's agent, a [chat page](#browser-chat), and the [route that runs a schedule once](#when-a-schedule-fires). Reloads the agents when a file changes, and opens a chat. |
| `teve start` | Serves the agents and the routes of their channel files on the server in `TEMPORAL_ADDRESS`, or on the namespace in `temporal`. Registers the [schedules](#schedules) with Temporal. Stops on SIGINT or SIGTERM. |
| `teve deploy` | Deploys the worker to Vercel production. See [Deploy](#deploy). |
| `teve chat` | Opens a chat with an agent that a worker already serves. |
| `teve info` | Lists the agents, tools, skills, connections, schedules, and dynamic schedules. Exits with code 1 when an agent does not load. |

`dev` and `chat` take two options:

| Option | Default | Meaning |
| --- | --- | --- |
| `--agent <name>` | The only agent | The agent to chat with. Required when the project has several. |
| `--session <name>` | `dev` | The conversation to open or continue. |

`chat` and `deploy` each take one more option:

| Option | Command | Meaning |
| --- | --- | --- |
| `--remote` | `chat` | Connects to the server that `teve start` uses, not to the local server. |
| `--yes`, `-y` | `deploy` | Passes `--yes` to the Vercel CLI, which then asks no questions. |

In a chat, `/new` ends the conversation and starts a new one under the same session name. `/clear` [clears the conversation](#clear-a-conversation) and keeps the session. `/exit` quits. Ctrl+C during a turn [cancels the turn](#cancel-a-turn). Ctrl+C at the prompt, or a second Ctrl+C during the turn, quits.

### `teve init`

`teve init <directory>` creates the directory when it does not exist. It writes each file below that the directory lacks, and it never overwrites a file.

| File | Content |
| --- | --- |
| `package.json` | A private ES module package named after the directory, with the scripts `dev` (`teve dev`) and `start` (`teve start`). |
| `pnpm-workspace.yaml` | Only with pnpm. `allowBuilds` for five packages that ship prebuilt binaries, because pnpm 12 fails an install that has unapproved install scripts. |
| `.gitignore` | `node_modules`, `.teve`, and the `.env` files except `.env.example`. |
| `.env.example`, `agent/agent.ts`, `agent/instructions.md`, `agent/tools/get_weather.ts` | A starter agent on `anthropic/claude-opus-5.5` through the AI Gateway, with a tool that returns made-up weather. `teve init` writes these files only when the directory has no `agent/` or `agents/` directory. |

Then it adds teve, at the version that runs `teve init`, and Zod, when `package.json` lacks them. When `package.json` lists both, it installs the project's packages.

`teve init` uses the package manager of the directory's lockfile: `pnpm-lock.yaml`, `package-lock.json`, `yarn.lock`, or `bun.lock`. Without a lockfile, it uses the package manager that ran it, such as pnpm for `pnpm dlx teve init`, and npm otherwise.

`teve dev` and `teve chat` choose the Temporal server in this order:

1. The server in `TEMPORAL_ADDRESS`, when the variable is set.
2. A server that already listens on `localhost:7233`.
3. `teve dev` only: a dev server that teve starts. It runs the `temporal` CLI from your `PATH`, or the build that the Temporal SDK downloads when the CLI is not installed. The server keeps its data in `.teve/temporal.db` and serves the Temporal UI at `http://localhost:8233`.

`teve start` and `teve chat --remote` choose the Temporal server in this order, and fail when neither is set:

1. The server in `TEMPORAL_ADDRESS`.
2. The Temporal Cloud namespace in `temporal` in the project config.

## Environment variables

teve loads `.env.local` and then `.env` from the project root. A variable that is already set keeps its value.

| Variable | Meaning |
| --- | --- |
| `TEMPORAL_ADDRESS` | The Temporal server, such as `my-namespace.tmprl.cloud:7233`. It overrides `temporal` in the project config. |
| `TEMPORAL_NAMESPACE` | The namespace. The default is `default`. |
| `TEMPORAL_API_KEY` | An API key for Temporal Cloud. |
| `TEMPORAL_TLS_*` | TLS settings, as in [Temporal's environment configuration](https://docs.temporal.io/develop/environment-configuration). |
| `AI_GATEWAY_API_KEY` | The key for the AI Gateway, when the project config sets no `provider`. |
| `CLAUDE_CODE_OAUTH_TOKEN` | A sign-in to a Claude plan, for an agent on the [Claude Code harness](#claude-code-harness). |
| `ANTHROPIC_API_KEY` | A key of the Claude API, for an agent on the Claude Code harness that has no plan token. A `provider` such as `@ai-sdk/anthropic` reads the same variable. |
| `PORT` | The port for the channel routes and the sign-in callback route, and for the chat page of `teve dev`. The default is 3000. `teve start` opens this port even when there are no channel routes or declared connections. |
| `TEVE_PUBLIC_URL` | The address at which a browser reaches the routes. A sign-in's [callback URL](#the-callback-route) starts with it. |
| `TEVE_CODE_MODE_SIGNING_KEY` | Current key for signing and verifying code-mode continuations. Agent loading requires at least 32 UTF-8 bytes when the agent offers `workflow()`. |
| `TEVE_CODE_MODE_PREVIOUS_SIGNING_KEY` | Optional key for verifying code-mode continuations during rotation. When set, it must contain at least 32 UTF-8 bytes. |
| `VERCEL_TOKEN`, `VERCEL_TEAM_ID`, `VERCEL_PROJECT_ID` | The Vercel account that `VercelSandbox` creates sandboxes in. |
| `BOAT_API_KEY`, `BOAT_API_BASE_URL` | The Boat API key (`boat_...`) and optional base URL override (default `https://boat.dev/api/v1`) for `BoatSandbox`. |

teve does not read Temporal CLI profile files.

## Client API

`@nautilusengineering/teve/client` talks to sessions from your own code. Each function takes a `Client` from `@temporalio/client`.

| Function | What it does |
| --- | --- |
| `sendMessage(client, { agent, session, text, ...options })` | Sends a message, starts the session if it is not running, and returns an async iterator of what the session does for that message until the turn stops. |
| `answerQuestion(client, { agent, session, callId, answer })` | Answers the question that the session waits on, and returns an async iterator of what the session does next until the turn stops again. `answer` is the label of an option or the person's own words. |
| `cancelTurn(client, { agent, session, turnId? })` | [Cancels the turn](#cancel-a-turn) that the session runs. Returns `{ status }` at once: `"accepted"`, or `"no_active_turn"` when the cancel stops nothing. |
| `clearSession(client, { agent, session })` | [Clears the conversation](#clear-a-conversation) and keeps the session. Returns when the conversation is gone. |
| `getMessages(client, { agent, session })` | Returns the conversation as AI SDK messages. After a [compaction](#compaction), it starts with the summary. After a clear, it is empty. |
| `getSandboxState(client, { agent, session })` | Returns the recorded sandbox state, or `null` if the session has no sandbox record. Reads the `sandboxState` Temporal Query without opening the sandbox or starting a turn. |
| `endSession(client, { agent, session })` | Ends the session. A session with a sandbox stops the command that is running and deletes the sandbox first. The next message starts a new conversation. |
| `sessionWorkflowId({ agent, session })` | Returns the workflow ID, `teve:<agent>:<session>`. |
| `readTask(client, { agent, session, taskId, auth })` | Returns the task's status and recent child events with a truncation flag. Reads with Queries. |
| `followTask(client, { agent, session, child, auth, offset? })` | Streams the child named by a received `child.opened` event. Pass the last received offset plus one to resume. |

For native client tools, `sendMessage` advertises client fulfillment when you pass `approvals: true` or `clientTools`. Supply the requester's verified `auth`. `pendingInteractions(client, ref)` lists pending calls. To complete one, pass `{ ...ref, auth, interactionId, claim }` to `claimTool`. Generate the claim with `createToolClaim()` and keep it on the instance that will fulfill the call. Pass the same fields plus `output` or `error` to `submitToolResult`. A successful `output` can be `null`.

The `@nautilusengineering/teve/http-client` entry exports `createTeveHttpClient` for the equivalent HTTP operations. Its `sendMessage` takes an optional session ID as its first argument. With `undefined`, the route creates the session and sends the declaration in the same request.

```ts
import { createTeveHttpClient, createToolClaim } from "@nautilusengineering/teve/http-client";

const http = createTeveHttpClient({ baseUrl, auth: { bearer: getToken } });
const [pending] = await http.pendingInteractions(sessionId);
if (pending?.request.kind === "client-tool") {
	const claim = createToolClaim();
	await http.claimTool(sessionId, pending.interactionId, claim);
	await http.submitToolResult(sessionId, pending.interactionId, claim, { output: "America/New_York" });
}
```

A claim stays with its first client. If a connection drops, the client can submit a known result with the original claim. Use the session and call IDs to deduplicate local work before retrying. If the claim is lost, the call must expire or be cancelled.

`getSandboxState` returns `sessionId` (the stable ID teve gives the provider), `providerName`, provider-specific `state`, `stateProtocolVersion`, and `generation` when recorded. For example, `state` contains `sandboxName` for Vercel or `containerName` for Docker. The `default` provider nests the selected provider and its state inside `state`. When `running` is present, the sandbox may be running and `running.idleTimeoutMs` gives its idle-stop timeout. A missing `running` field means there is no idle stop tracked for this sandbox. The provider's live status can differ from the record.

`sendMessage` takes these options:

| Option | Meaning |
| --- | --- |
| `context` | A list of strings that the model reads before the message. They are not part of the `message.user` value. |
| `turnPolicy` | `"steer"`, `"queue"`, or `"idle"`. It decides what a message does that arrives during a turn. The default is `"steer"`. See [A message during a turn](#a-message-during-a-turn). |
| `files` | A list of `{ url, mediaType, filename? }`. A `url` is an `https:` URL that the model's provider can open, or a [`channelFileUrl`](#a-channel-of-your-own) that a channel of the agent reads. |
| `auth` | Who sent the message, for a [user-scoped connection](#who-the-person-is). |
| `history` | Earlier conversation the session lacks, such as a chat your app kept after its session ended: a list of `{ role, text }` with the role `user` or `assistant`. Each becomes a turn of its own before the message, which then starts the next turn instead of joining one that runs. teve sets no limit of its own: the message and its `history` go in one Temporal Update, whose input the server refuses above its blob size limit (2 MB by default), and the entries count toward the context window and compaction like any turn. |
| `deliveryId` | The message's ID and the ID of its Update. A repeat in the same workflow run, or after continue-as-new for the session's last 32 messages, starts no turn. `sendMessage` then yields the first send's outcome, such as `turn.end`, as its one event. A repeat of a message that `submitMessage` admitted yields that message's turn, as `streamTurn` does. |
| `outputSchema` | A JSON Schema for the answer. The turn's `turn.end` value then has the answer as `data`, and an empty `text`. The agent's [`structuredOutput`](#a-structured-answer-from-the-provider) decides how the model gives the answer. A message with `outputSchema` does not join a turn that runs. It starts the next one. |
| `replyTo` | The session that gets the answer of this message's turn, as a message. See [Send the answer of a turn to another session](#send-the-answer-of-a-turn-to-another-session). |
| `taskQueue` | The task queue of the worker, when it is not `teve`. |

`sendMessage` and `answerQuestion` yield the model provider's `source` parts when `includeSources` is `true`, and `reasoning.delta` when `includeReasoning` is `true`. The default iterator yields session events and text deltas. To include either when resuming a stream, pass the same option as the fifth argument to `streamTurn`. Claude Opus 4.7 and later, Sonnet 5 and later, Haiku 5.5 and Fable stream thinking with empty text by default, so `includeReasoning` yields nothing for them unless the agent sets `modelOptions: { providerOptions: { anthropic: { thinking: { type: "adaptive", display: "summarized" } } } }`. On Opus 4.7 and 4.8 that setting also turns thinking on.

A turn iterator stops on completion, failure, cancellation, a question, or an interaction pause. The last value from `sendMessage` or `answerQuestion` is `turn.end`, `turn.error`, `turn.cancelled`, `question.asked`, or `turn.paused`. Use `streamTurn` with a saved offset to read the turn after submitting an interaction response. A sign-in does not stop the iterator. The turn continues by itself when the sign-in ends:

| `type` | Other fields | When |
| --- | --- | --- |
| `message.user` | `text`, `id`, `answers` | The session received the message. `id` is the ID that `sendMessage` gave the message. `answers` is the `callId` of the question that the message answered, and is missing for any other message. |
| `text.delta` | `text` | The model streamed part of its answer. |
| `text.reset` | | A model call started over after a provider error or a worker restart. Drop the text and reasoning since the last `tool.result` or `tool.error`, or since the turn began. When an earlier step of the turn called no tool, such as a step before a `stop` hook continued the turn, this also drops that step's text and reasoning. |
| `reasoning.delta` | `text` | The model streamed part of its reasoning. Only with `includeReasoning: true`. |
| `tool.call` | `callId`, `tool`, `input` | The model requested a tool. |
| `tool.result` | `callId`, `tool`, `output` | A tool returned. |
| `tool.error` | `callId`, `tool`, `message` | A tool failed. |
| `call.requested` | `callId`, `owner`, `capability`, `input` | A covered call was requested. |
| `call.started` | `callId`, `clearedBy`, `taskId` | The call cleared policy and execution started. |
| `call.settled` | `callId`, `outcome`, `output`, `error`, `cause`, `reason` | The call completed, failed, was rejected, or was interrupted. |
| `interaction.opened` | `interactionId`, `subject`, `request`, `audience` | An approval or client tool is waiting. |
| `interaction.settled` | `interactionId`, `outcome`, `response`, `reason` | The interaction closed. |
| `response.submitted`, `response.admitted`, `response.settled` | `responseId` and submission or outcome fields | The approval response was submitted, admitted, or applied. |
| `turn.paused` | `turnId`, `awaiting` | The turn waits for the listed interactions. |
| `turn.end` | `text`, `data` | The turn ended. `text` is the final answer. It is empty when the agent ended the turn with `no_reply`. A turn whose message had an `outputSchema` has the answer in `data`, and an empty `text`. |
| `turn.error` | `message` | The turn failed. The session stays open. |
| `turn.cancelled` | `id`, `clear` | A cancel stopped the turn, or a [clear](#clear-a-conversation) did. `id` is the ID of the cancel or of the clear. `clear` is `true` for a clear, and is missing for a cancel. The session stays open. |
| `context.started` | `changeId`, `kind`, `inputTokens` | A [compaction](#compaction) started. `kind` is `"compaction"`. `inputTokens` is the count that started it. |
| `context.settled` | `changeId`, `kind`, `outcome`, `stage`, `contextTokens`, `message` | The compaction ended. `outcome` is `"completed"`, `"failed"`, or `"cancelled"` when a cancel stopped the turn. `stage` says what stayed word for word: `"tail"` for the recent messages, `"text-tail"` for their text, `"summary-only"` for nothing. `contextTokens` estimates the rest. `message` is the error of a failed one. |
| `question.asked` | `callId`, `tool`, `question` | The agent asked a question with `ask_question`, and the turn waits. `question` has the `prompt` and, for a choice, the `options`, each with a `label` and a `description`. |
| `signin.asked` | `callId`, `tool`, `attemptId`, `name`, `callbackUrl`, and the challenge | A tool call needs a [sign-in](#sign-in) to the connection `name`, and the turn waits. The challenge is `displayName`, `url`, `userCode`, `expiresAt`, and `instructions`, each present when the provider gave it. |
| `signin.settled` | `attemptId`, `name`, `outcome`, `reason` | The sign-in ended. `outcome` is `accepted`, `declined`, `failed`, `withdrawn`, or `expired`. |

```ts
import { Client, Connection } from "@temporalio/client";
import { answerQuestion, sendMessage } from "@nautilusengineering/teve/client";

const client = new Client({ connection: await Connection.connect() });
const thread = { agent: "weather", session: "thread-42" };

let callId: string | undefined;
for await (const output of sendMessage(client, { ...thread, text: "Weather in Paris?" })) {
	if (output.type === "turn.end") console.log(output.text);
	if (output.type === "question.asked") {
		console.log(output.question.prompt);
		callId = output.callId;
	}
}

// Later, when the person has answered the question:
if (callId !== undefined) {
	for await (const output of answerQuestion(client, { ...thread, callId, answer: "Celsius" })) {
		if (output.type === "turn.end") console.log(output.text);
	}
}
```

Both functions throw in two cases. The session refuses a call, such as an answer to a question that no longer waits or a file with a `url` that does not parse. Or the session ends before the turn stops.

### Respond to an approval

To allow approvals from a trusted backend, pass `approvals: true` and the verified caller's `auth` to `sendMessage` or `submitMessage`. `sendMessage` yields through the first `turn.paused` event. `submitMessage` returns a receipt as soon as the workflow takes the message. Use `pendingInteractions` to recover open requests after reconnecting.

```ts
import { pendingInteractions, respond, sessionStreamOffset, streamTurn } from "@nautilusengineering/teve/client";

const [request] = await pendingInteractions(client, ref);
const offset = await sessionStreamOffset(client, ref);
await respond(client, {
	...ref,
	auth,
	deliveryId: "draft-review-42",
	answers: [{ interactionId: request.interactionId, optionId: "approve" }],
});
for await (const event of streamTurn(client, ref, offset)) {
	console.log(event);
}
```

`respond` returns after it records one or more decisions in a single Update. Use `optionId: "deny"` with optional `text` to refuse a call. An identical delivery retry returns the same receipt while the receipt is retained. A new answer to a settled request receives a stale-interaction error.

The requester can also type an option ID, label, or number. Other text from the requester withdraws unanswered approvals and joins the turn, including under the `queue` policy. Messages from other principals wait for a later turn while an approval is open. An `idle` message also waits. For a protected turn, an identified caller must be the requester or the session's initiator to cancel or clear it. Trusted backend calls may omit `auth`. An unidentified caller can also stop the turn.

### A message during a turn

A message with `clientTools` gets its own turn, even when several deliveries are queued. During a client-tool wait, the requester's ordinary text withdraws the pending call and steers the turn. A declaration-bearing message from that requester can withdraw the pending call and start a new turn. Other senders queue while the tool waits.

Each caller of `sendMessage` gets the outputs of a turn from its own message on. The `turnPolicy` of a message decides which turn that is when a turn already runs:

| `turnPolicy` | What the message does |
| --- | --- |
| `"steer"` | The message joins the turn that runs. The model reads it at the turn's next model call, after the tools of the current step have returned. When the turn ends with no further model call, the message starts the next turn. |
| `"queue"` | The message waits, and starts the next turn. It ends a `sleep` and withdraws a question that waits. |
| `"idle"` | The message waits until the session has no turn and no other message that waits. It then starts a turn of its own. It ends no `sleep`, it withdraws no question, and it is never the answer to a question. |

A message that joins a turn ends a `sleep` and withdraws a question that waits. Its caller gets the outputs from its own `message.user` value to the place where that turn stops, and both callers receive the same end of the turn.

A message does not stop a model call that runs. A long answer finishes first, and the turn then ends, so a message that arrives during the answer starts the next turn.

An agent on the Claude Code harness takes a message during a turn in the same way. [Differences from teve's own loop](#differences-from-teves-own-loop) names two details that differ.

A message whose text answers the question that the session waits on is that question's answer, as the [`ask_question` row](#tools-from-eve) describes. Its caller gets the outputs from the answer to the place where the turn stops next.

Use `"idle"` for a message that no person wrote, such as the result of work in another session. A turn that waits for a person's answer can wait for days, and a message with the `idle` policy waits as long. Two such messages get two turns, in the order in which they arrived. The HTTP channel takes `"steer"` and `"queue"` only.

### Send the answer of a turn to another session

A message with `replyTo` names a second session. When the turn of the message ends with an answer, the first session sends the answer to the second session as a message. Use it to do work in one session and to tell another session only what the work found. The conversation of the second session gets the answer, and none of the tool calls and messages that led to it.

```ts
import { sendMessage } from "@nautilusengineering/teve/client";

for await (const output of sendMessage(client, {
	agent: "weather",
	session: "nightly-checks",
	text: "Check the forecast for the launch site. Answer only when rain is likely.",
	replyTo: {
		agent: "weather",
		session: "main",
		context: ["The next message is the result of a nightly check. No person wrote it."],
	},
})) {
	// Consume the iterator to run the turn.
}
```

What the first session sends depends on how the turn ended:

| The turn | What the second session gets |
| --- | --- |
| Ends with an answer | A message with the answer. |
| Ends with [`no_reply`](#tools-from-eve), or with any other empty answer | Nothing. |
| Fails | A message with the reason. |
| Is stopped by a cancel or a clear | Nothing. |
| Stops at a question or a sign-in | Nothing, until the turn ends. |

An agent whose background sessions have `no_reply` therefore decides for each turn whether the other session hears of it.

`replyTo` has these fields:

| Field | Meaning |
| --- | --- |
| `agent`, `session` | The second session, as in `sessionWorkflowId`. It can be a session of another agent, when a worker on the same task queue serves that agent. |
| `context` | A list of strings that the model of the second session reads before the message. |
| `auth` | The sender of the message. Without it, the message has no sender, and a [user-scoped connection](#who-the-person-is) gets no token in its turn. |
| `schedule` | `{ definition, instance?, occurrenceId? }`. With it, the turn of the second session has no person present, as in [a session that a schedule started](#what-a-firing-does): `ask_question` returns `unavailable`, and a tool call that needs a sign-in fails. |
| `text` | `{ reply?, error? }`: the text of the message for a turn that ended with an answer, and for a turn that failed. The first `{text}` in each stands for the answer or for the reason. Without `reply`, the text is the answer alone. Without `error`, the text is `The turn failed: {text}`. |

The message to the second session has these properties:

- Its ID is the ID of the first message with `:reply` after it. A session answers each ID once, so the second session gets one message for one turn.
- It has the `idle` policy. It starts a turn of its own when the second session has nothing else to do, and it never answers a question that a person was asked.
- It starts the second session when that session does not run.
- It has no `replyTo` of its own, so two sessions cannot send answers back and forth.

A message with `replyTo` does not join a turn that runs. It starts the next one. When one turn takes several messages that waited, the turn's answer goes to the session that the last of them names.

A session refuses a `replyTo` that names the session itself. A turn whose message has an `outputSchema` has its answer in `data` and an empty `text`, so it sends nothing.

The first session sends the answer before it takes its next message. When the send fails for ten minutes, the session logs a warning and goes on, and the turn stays as it ended.

### Cancel a turn

`cancelTurn` stops the turn that a session runs. The session stays open, and the next message starts a new turn. The HTTP channel's cancel route, A2A's `CancelTask`, the stop button of the chat page, and Ctrl+C in the terminal chat all do the same.

A cancel returns at once, before the turn has ended. The turn's end arrives where the turn's other outputs arrive: as `turn.cancelled` from `sendMessage`, and as `turn.settled` with the outcome `cancelled` in eve's stream.

| What runs when the cancel arrives | What the cancel does |
| --- | --- |
| A model call | Stops the call at the provider. Temporal tells the call of the cancel with the reply to a heartbeat, so the stop takes a few seconds, and the turn ends when the call has stopped. |
| A sandbox command | Stops the command, within a few seconds for the same reason. The session keeps its sandbox. |
| `sleep`, or a question from `ask_question` | Ends the wait at once. The question no longer waits, and an answer to it is refused. |
| A [sign-in](#sign-in) to a connection | Ends the wait at once. The sign-in no longer waits, and its callback is refused. The next turn asks for a new sign-in. |
| A tool of an agent with no sandbox | Ends the session's wait for the tool at once. The worker signals `ctx.abortSignal` via heartbeats. If the tool keeps running, the session drops its result. |

After a cancel, the conversation that the model reads has these things from the turn:

- Each message of the turn, also one that joined it.
- Each step that finished, with its tool calls and results.
- Each tool call that it stopped, with the result `The turn was cancelled before this call finished.`
- After a message that no finished step answered, `[The turn was cancelled before it finished.]`

A model call that the cancel stopped leaves no text.

`turnId` names the turn to cancel, in the form that eve's stream gives it: `turn_0` for a session's first turn, `turn_1` for the next. A cancel that names another turn than the one that runs does nothing. Pass the turn that you saw, so that a cancel that arrives late stops no newer turn.

A cancel that stops nothing returns `"no_active_turn"`. A message that waited for the next turn starts that turn after the cancel.

### Clear a conversation

`clearSession` removes the conversation of a session and keeps the session. The next message starts a turn with no earlier message. The HTTP channel's clear route, `clear()` of eve's client, and `/clear` in the terminal chat all do the same.

```ts
import { clearSession, sendMessage } from "@nautilusengineering/teve/client";

await clearSession(client, thread);
for await (const output of sendMessage(client, { ...thread, text: "Start again." })) {
	if (output.type === "turn.end") console.log(output.text);
}
```

A clear removes these things:

- Every message of the conversation, with the summary of a compaction.
- The token count that the session keeps to decide when to compact.
- Claude Code's transcript, for a session on the [Claude Code harness](#claude-code-harness). The next turn starts a new conversation in Claude Code.

A clear keeps these things:

- The session, with its workflow ID and its stream. The events from before the clear stay in the stream.
- The sandbox and its files.
- The channel that the session belongs to, and the channel's state.
- What a [memory](#memory) provider stored. The next turn recalls again.

The agent's instructions, tools, and skills are not part of the conversation. Every turn loads them, also the turn after a clear.

A clear does not wait for a turn that runs. It stops the turn [as a cancel does](#cancel-a-turn), and it removes the conversation when the turn has ended. The turn ends with `turn.cancelled`, which has `clear: true` and the ID of the clear. A question or a sign-in that the turn waited on no longer waits. A cancel that arrives while the clear stops the turn does nothing.

A message that waits for a turn of its own stays. Its turn starts after the clear, with no earlier message.

`clearSession` returns when the conversation is gone, so the next `sendMessage` starts in the empty conversation. It throws for a session that does not run. The HTTP channel's route returns when the session has the clear, as eve's does.

A clear publishes two events on the session's stream, after the end of a turn that it stopped. `sendMessage` yields the outputs of one turn, so it yields neither of them. The `events` Query returns both:

| `type` | Other fields | When |
| --- | --- | --- |
| `context.started` | `changeId`, `kind` | A clear starts to remove the conversation. `kind` is `"clear"`. `changeId` is the ID of the clear. |
| `context.settled` | `changeId`, `kind`, `outcome` | The conversation is gone. `outcome` is `"completed"`. |

In eve's stream, a clear is a delivery and a context change. The stream has `context.started` and `context.settled` with the kind `clear`, and the `context.settled` fact has `selects: null`. The turn after the clear has `follows: null`, so eve's client shows the conversation from that turn.

The instructions and the tools stay in the [prompt cache](#prompt-caching). While the cache entry lives, the first model call after a clear reads them from the cache. A session that [keeps its cache warm](#keep-the-cache-of-an-idle-session-warm) stops at a clear, and starts again after its next model call.

#### Differences from eve

- eve ends a message that waits to join the stopped turn as `ignored`. teve keeps such a message. When the model read it before the turn stopped, the clear removes it with the rest of the conversation. Otherwise it starts the next turn.
- eve ends a clear of a session that has not had its first message as `ignored`. teve clears the empty conversation and ends the clear as `applied`.
- eve gives a context change an ID of its own. In teve, the `changeId` of a clear is the `deliveryId` of the clear.
- eve withdraws tool approvals and ends working tasks on a clear. teve has neither.

### The updates behind the functions

`sendMessage`, `answerQuestion`, `cancelTurn`, and `clearSession` each send a Temporal Update with the same name. Code that calls Temporal directly can send them too, and wait for the result with no stream:

| Update | Argument | Result |
| --- | --- | --- |
| `sendMessage` | `{ id, text, context?, turnPolicy?, files?, auth?, history?, outputSchema?, replyTo? }` | Where the turn for the message stopped. |
| `answerQuestion` | `{ callId, answer, id? }` | Where the turn stopped next. |
| `cancelTurn` | `{ turnId? }` | `{ status }`, at once. |
| `clearSession` | None | Nothing, when the conversation is gone. |

`history` and `outputSchema` are those of [a schedule's `send`](#what-a-firing-does). The result of the first two is `{ type: "reply", text, data? }`, `{ type: "error", message }`, `{ type: "cancelled" }`, `{ type: "question", callId, tool, question }`, or `{ type: "sign-in", ... }` with the fields of `signin.asked`. An update that returned for a sign-in does not return again when the turn ends, so read the stream for the rest of that turn.

The callback route sends a fourth update, `completeSignIn`, with `{ attemptId, nonce, callback }`. The session refuses it when no sign-in waits for that attempt. The `id` of a message is any string that you choose. A session answers each `id` once, so a message that you send again with the same `id` returns the first result and starts no turn.

An answer with an `id` appears in the session's stream as a `message.user` event with that `id`, as an answer that a person typed does. The A2A channel finds its answers in the stream this way.

A session also answers the `events` Query. It takes a stream offset and returns `{ events, next, end }`: the session's events from that offset with the offset of each, the offset to ask for next, and the offset after the stream's last item. One answer holds about 256 KB of events. An event that this version published has an `at` field with the time of its publication in milliseconds. The A2A channel reads the events with this Query. The Query also returns a `cancel.ignored` event, with the `id` of the cancel, for each cancel that stopped nothing. `sendMessage` and `answerQuestion` leave that event out.

The Query takes a second offset, `before`. With it, the answer holds the newest events below `before` and at or above the first offset, oldest first, again about 256 KB of them. `next` is then the `before` of the page of older events, and it equals the first offset when no older event is left. A reader of the end of a long session asks with `before` set to a large number and reads back from there.

Every other reader of the stream in teve reads with a second Query, `streamItems`, and spends none of the session's Updates: `sendMessage`, `answerQuestion`, `streamTurn`, `followTask`, the HTTP channel's stream route, turn hooks, and the delivery of a turn to a channel. While items arrive, a reader sees each within about 100 ms. After a quiet stretch, it sees the next item up to a second late. While no worker runs, a reader waits for one, as before. A worker from an earlier version of teve has no `streamItems` Query, so deploy the worker before clients that read with it.

`sendMessage` starts the session with Temporal's Update-With-Start, for which Temporal recommends Temporal Server 1.28 or later. A worker from an earlier version of teve has no `sendMessage` update, so deploy the worker before the code that calls `sendMessage`. The `message` signal of earlier versions still starts a turn, with no result.

### The events of earlier turns

A long session continues as a new workflow run. The next run carries the live stream items of the last turn. In a session with tasks, it also carries the preceding turn when a clear follows that turn and its encoded stream items fit within 128 KiB.

With `eventHistoryBytes` in `defineAgent`, the next run also keeps the session events of the turns before it: the messages, the tool calls, the tool results, and the end of each turn. It keeps the newest of them, up to that many bytes of JSON, each at the offset that it had in the stream. The `events` Query returns them before the events of the stream.

```ts
export default defineAgent({
	model: "anthropic/claude-sonnet-4.5",
	eventHistoryBytes: 1_000_000,
});
```

- The events are part of the input of the next run. Without [External Storage](#session-state-over-2-mb), keep the conversation and these events under Temporal's limit of 2 MB for a payload.
- The parts of each model call are not kept, so the text that a model wrote between two tool calls is not in the events. A `turn.end` has the reply.
- The HTTP channel stream route reads the live stream. The `events` Query also returns retained events from earlier turns.
- A run that started before the agent had `eventHistoryBytes` has no older events. The turns from then on are kept.

eve stores the whole stream of a session, so its clients read any session from line 0.

## Worker API

`@nautilusengineering/teve/worker` serves agents from a worker process that you run yourself.

`createTeveWorker({ root, connection, namespace?, taskQueue?, provider?, registry?, dataConverter?, shutdownGraceTime?, claudeSdk?, toolArtifacts? })` returns a Temporal `Worker` that serves every agent under `root`. Call `run()` on the worker. `taskQueue` and `provider` override the project config. `shutdownGraceTime` is how long a stopping worker lets running model and tool calls finish before it cancels them; the default, 0, cancels them at once, so match it to how long your host waits after it asks the process to stop. `claudeSdk` is a function that returns the Claude Agent SDK for the [Claude Code harness](#claude-code-harness). The default loads the installed package, and a test passes a scripted SDK.

Pass an `AgentRegistry` as `registry` to reload agents while the worker runs. Call `registry.load()` to read the agent files again. `load()` returns one message for each agent that failed to load, and a failed agent keeps its last good version.

`createChannelHandler({ registry, client, taskQueue?, devAgent? })` returns a function that answers a `Request` for one of the project's channel routes with a `Response`, and returns `undefined` for any other request. Call it from a server of your own. `serveChannels(handler, port)` serves the function over HTTP, as `teve start` does. `client` is a `Client` from `@temporalio/client`. `devAgent` names the agent that has the [HTTP channel](#which-agent-has-the-channel) without a `channels/eve.ts`, as `teve dev` does for the agent of its chat. The function also has `receive`, which [starts a conversation from your side](#start-a-conversation-from-your-side).

`createConnectionCallbackRoutes({ client })` returns a function of the same kind for the [sign-in callback route](#the-callback-route). It serves the sessions of every agent in the client's namespace.

`syncSchedules({ registry, client, taskQueue? })` makes the Temporal Schedules of the registry's agents match their [schedule files](#schedules), and returns the IDs that it `created`, `updated`, and `deleted`. Call it when your worker starts, and again after `registry.load()` when a schedule file changed. `createDevScheduleRoutes({ registry, client, agent })` returns a function that serves the route that runs a schedule once.

`connectionIndex(connections)` returns the part of the system prompt that lists an agent's connections. A registry that changes an agent's connections in `get` uses it to list the new ones.

`registry.resolve(name, turn)` returns the agent for one turn. For an agent with [dynamic definitions](#dynamic-definitions), it runs the agent's functions, which build the agent from its files. A registry that changes what `get` returns must therefore override `resolve` as well for such an agent. teve fails the turn with an error that says so when the two disagree about the agent's name.

A sign-in needs the address of your server. Set `TEVE_PUBLIC_URL`, or set `registry.publicUrl` on a registry that you pass to `createTeveWorker`.

`createTeveWorker` installs model middleware for [message files](#files-of-a-message), [tool media](#return-an-image-or-pdf-from-a-tool), [provider-managed web search](#provider-managed-web-search), model refusals, and provider requests. Its request middleware sends Anthropic the schema for [structured answers](#a-structured-answer-from-the-provider) with the keys in the caller's order.

Without a `registry`, `createTeveWorker` builds the sandbox templates before it returns. With one, call `registry.prepareSandboxes()` to build them, or let each session build its template on first use. `registry.log` receives the progress lines of a template build. Set it to a function of your own to send them elsewhere.

### Tool artifact storage

`createTeveWorker` and `teve.config.ts` accept `toolArtifacts: { project, store }`. All workers that poll a project's tasks must share the same project ID and backing store. Built-in stores include `localToolArtifactStore` (dev/single-host SQLite, auto-enabled by `teve dev`), `sandboxToolArtifactStore` (for remote sandboxes), `postgresToolArtifactStore` (with optional blob byte offloading), and `blobToolArtifactStore` (S3/R2/Vercel Blob). See [Tool artifact storage](./tool-artifacts.md).

The store receives a scope identifying `(project, namespace, workflowId, firstRunId)` (preserved across continue-as-new; fresh on restarted sessions; separate for delegated children). After server-side session authorization, hosts call `resolveToolArtifact(storage, { namespace, workflowId, firstRunId }, handle)` from `@nautilusengineering/teve/tool-artifacts` (loads neither worker nor SQLite). Use `verifyToolArtifactStore` to test custom stores.

- `put(scope, object, expiresAt, quota)` commits the immutable object, quota reservation, and lease atomically. The quota applies to distinct handles of the same `object.descriptor.kind` in that scope. Media uses 24 MiB, and its `maxObjects` is `Infinity`. Archived results use a separate limit of 16 objects and 8 MiB. An identical write uses no additional quota while the object counts toward the limit. A write for released media reserves quota again.
- `releaseMedia(scope, handles, signal)` frees quota for the listed media. The bytes remain readable through their current expiry. Later renewal skips released media.
- `read(scope, handle)` returns the object only while the scope is unexpired. The store sweeps expired objects, including objects left by terminated workflows.
- `lease(scope, expiresAt, operation, signal)` renews an existing open scope on `extend`. On `close`, the store caps expiry at the supplied time and rejects later writes and extensions to that closed lease. The store observes the abort signal.

A write or turn boundary renews the lease through the session's idle deadline plus seven days. On normal close, cancel, or idle expiry, the worker caps the lease at seven days from close. On termination the last lease expires on its own. Lease renewals use a two-second store timeout and failures are logged. Model requests do not renew leases.

### Session state over 2 MB

Temporal refuses a payload over 2 MB. When a session continues as a new workflow run, it sends its conversation and its stream of events in one payload, so a long session reaches the limit. The session's workflow task then fails with `[TMPRL1103] Attempted to upload payloads with size that exceeded the error limit`. A session in that state answers no message and no query.

To let a session pass the limit, pass a `dataConverter` with Temporal's [External Storage](https://docs.temporal.io/external-storage) to `createTeveWorker`. The worker then writes each payload of 256 KiB or more to a store of yours, and the history holds a reference to the payload.

```ts
import { Client } from "@temporalio/client";
import { ExternalStorage } from "@temporalio/common";
import { createTeveWorker } from "@nautilusengineering/teve/worker";

const dataConverter = { externalStorage: new ExternalStorage({ drivers: [driver] }) };
const worker = await createTeveWorker({ root, connection, dataConverter });
const client = new Client({ connection: clientConnection, dataConverter });
```

Give the same `dataConverter` to every `Client` that talks to a session. A client without it cannot read a reference, and a worker without it cannot run a session that holds one. Deploy the clients before the worker.

A session on the [Claude Code harness](#the-summary-of-a-long-conversation) carries Claude Code's transcript. A worker with External Storage lets the transcript reach 8 MB before the session summarizes for its size, and a worker without it 1 MB.

`teve start` and `teve dev` set no data converter.

eve has no such option, because Vercel Workflow accepts a payload of 50 MB.

## Subagent definitions

A local specialist lives in `agent/subagents/<name>/agent.ts` and exports
`defineAgent({ model, description })`. Its directory name becomes its tool name.
The name `agent` is reserved for the root copy.

To opt in to root copies, re-export the default from `@nautilusengineering/teve/tools/agent` in
`agent/tools/agent.ts`. The `agent()` factory returns the same tool.
A specialist with `tool: false` stays in the catalog for program dispatch.
A matching `disableTool()` file removes it from the catalog.
An authored tool can share the name of a hidden specialist.

Managed subagents require the native harness. Each child has its own sandbox.
Root copies omit channels, schedules, memory providers, prompt cache keep-warm,
and tools with `availableInSubagents: false`. Specialists use their own configuration.
Deferred visibility, nested subagents, and remote definitions are unsupported.

## Subagents and tasks

The `agent` tool and exposed specialists accept `{ message, taskId? }`.
A new call returns a receipt with a task ID. The same tool can take the
task ID to continue the child's conversation. A correction sent during
work waits for its own child turn. Each child starts with an empty
conversation. It receives the accepted caller's identity and schedule
restrictions and resolves its own credentials. Child tools and dynamic
definitions can read the parent session and original call in
`ctx.session.parent`.

A turn that offers delegation also offers `eve__task_wait({ timeoutSeconds? })`
and `eve__task_cancel({ taskId })`. Task results reach the model as
`<task_result>` messages in the current turn. A turn stays open while its
tasks work. An eligible steering message wakes a waiting turn. A message
from another principal waits for a separate turn.

The stream emits `task.started`, `call.started`, `child.opened`, `call.settled`,
and `task.ended`. The immediate `tool.result` contains the receipt.
The corresponding `call.settled` contains the child's reply or error.
`child.opened` identifies the child and the first call that opened it.

A parent can run 32 tasks at once, with up to four outstanding calls
per child and 48 calls per turn. Each call has 15 minutes of work time from
admission. The budget pauses while the child waits for a forwarded request.
If a call times out, the parent closes the child and settles its other
pending calls. The parent keeps the ten most recent idle children. A child
expires after at most 30 idle minutes and deletes its sandbox. A turn cancel stops
working tasks. Clearing or ending a session also closes idle children.

The opt-in `read_task({ taskId, cursor? })` tool and the trusted client reader return
the current status and up to 40 recent events in a 32 KiB response.
If a reply spans multiple responses, pass the returned `next` value as the
`cursor` argument to read the next part. The caller must own the task. Both
readers use Queries against the child.
The wait tool defaults to 1,800 seconds. Results and steering can end the
wait earlier.

For Eve HTTP clients, pass a received `child.opened` event to
`session.agent(opened).stream()`. The server checks the opening event in the
parent stream and the recorded child binding. Use `startIndex` to resume
and `follow: false` to read through the current tail.

Deploy the version that supports managed tasks to every worker on the task
queue before enabling delegation.

### Differences from eve

Root copies require explicit opt-in and have independent sandboxes. The
`agent()` factory takes no `models` option. `ctx.session.parent` includes
`sessionId` and `callId`. Eve also exposes `rootSessionId` and `turn`.

Task access is scoped to the parent session, principal, and initiator.
After the session enables tasks, each queued message starts its own turn.
Same-principal messages can still steer the active turn.
Each model step takes up to 50 KiB and 2,000 lines of task result bodies. Results
that do not fit wait for a later step. An oversized reply includes a preview and
the amount omitted. A structured result over 50 KiB returns an error.
Temporal bounds each delegated call to 15 minutes of work and expires idle children.
The parent limits admissions to 48 calls per turn and four outstanding calls
per child. Cancelling a working task closes its child. Once a task has ended,
its ID is unavailable to the cancel tool.

`read_task` is a teve compatibility tool that requires opt-in.
A same-principal correction can join the child's active turn. The first call owns
the output. Other calls the model reads in that turn settle with `outputOf`.
An unread correction stays queued for its own turn.

teve accepts one forwarded answer per `respond` submission. Typed messages
can answer a forwarded approval. Forwarded questions require an explicit
`respond` answer.

### Forwarded interactions

On the native harness, an identified requester on Eve HTTP or the direct client
with `approvals: true` can answer a child's question, sign-in, or approval in the
parent session. The
`interaction.opened` event carries a parent-facing ID and an `origin` with the
child session, interaction, and tool call. Sign-in links complete through the provider callback, and
the requester can decline with `optionId: "decline"`.
If the child takes more than 30 seconds to settle the interaction or refuse the
answer, the direct client receives a receipt with `pending: true`. The
`response.settled` event reports the outcome under the receipt's response ID.
For an applied answer, `interaction.settled` arrives first.
Only the task's requester can submit a forwarded answer, even when the
child has a custom approval policy. A child policy must accept that requester
for an approval to complete through the parent.
Cancellation, withdrawal, and expiry close the request on both sides. A
forwarded approval or question expires after 24 hours. A sign-in expires
after 10 minutes or at the provider's earlier deadline. If the parent has
ended, the child still enforces that deadline and deletes its sandbox when
it cannot report the expiry. Children started before this change retain the
24-hour Temporal execution limit set when they started.
Other channels return an
unsupported-interaction error. A child's tool catalog excludes client tools.

## Code mode

Add a static tool file to let the model write a JavaScript program.

```ts
// agent/tools/workflow.ts
import { workflow } from "@nautilusengineering/teve/tools/workflow";

export default workflow({ maxSubagents: 4 });
```

The tool takes `{ js }`, the body of an async function. The default
`mode: "task"` returns a task receipt and delivers the result to the
model in the current turn. With `mode: "execute"`, the call returns the
program's result directly. When the program logs to the console, the
result has the shape `{ result, logs }`. Both `console` and
`globalThis.console` write to the same bounded program log.

- `ctx.agents` lists the names and descriptions of authorized local agents, including specialists marked `tool: false`.
- `ctx.agent(name, { message, outputSchema?, files? })` starts a fresh child. It returns text or a structured reply validated by the child. Files use `{ url, mediaType, filename? }` with HTTPS URLs and no embedded credentials. The child receives the turn's pinned caller and schedule restrictions.
- `ctx.ask({ prompt, title?, display?, options?, allowFreeform?, initialOptionId? })` uses the session's question and answer path. A second concurrent question fails with a catchable error. The result has a `status` of `answered`, `cancelled`, or `unavailable`. An answered result includes `optionId` or `text`.
- `ctx.sleep(seconds)` starts a durable timer and returns `{ waitedSeconds }`.
- `ctx.progress(value)` publishes a `call.progress` event carrying the JSON value in `output`.

The JavaScript interpreter has no network access. When the program supplies
`files`, the model provider or worker may fetch the program-chosen HTTPS URL
under the same rules as a file in a message.

Await every host call. Use `Promise.all` to run independent calls together.
Child stream links arrive as `child.opened` events. The program closes each child
when its call settles and discards its stream binding. Follow the stream
while the call is active. Program children cannot be resumed through
delegation.

The program receives the full child reply if its JSON-encoded value fits
within 16 KiB. A larger reply fails the host call.

Steering stops a foreground program. A background program keeps running
through steering and can be stopped with `eve__task_cancel` and its task ID.
A cancelled or failed turn stops its programs and closes their children.

| Limit | Maximum |
| --- | --- |
| Program source | 32 KiB |
| Encoded step input, step output, and continuation | 256 KiB each |
| Host input, host output, and final program value | 16 KiB each |
| Host calls | 16 per program and 4 per batch |
| Agent calls | The lower of `maxSubagents` and the host-call limit. `maxSubagents` accepts 1–128 and defaults to 100. |
| Progress | 16 updates per program, up to 1 KiB each |
| Console logs | 8 KiB per program |
| Guest interpreter | 2 seconds of CPU, 10 seconds of wall time, and 64 MiB of memory per step |
| Program lifetime | 15 minutes, including waits |

Programs share the session's task budget. When the current run lacks space
for a batch and its resume step, the workflow refuses the batch before
dispatch. Program failures include `completedHostCalls` so the model can
account for calls that already finished.

Each worker signs new continuations with its current key and accepts
signatures from either configured key. During rotation, every worker
that can resume a program needs to accept both keys until programs that
used the old signer have finished. A continuation also requires the
same runner version. A version mismatch fails the program.

### Calling tools from a program

Set `workflow({ mode: "execute", tools: true })` to expose
`await tools.<name>(input)` and `await search({ query })`. The catalog is
the callable subset of the tool list offered at the current model step.
Use bracket notation for tool names that are not JavaScript identifiers.
Search returns matching names, descriptions, and input signatures.
Connections use the offered `teve__tool` and `teve__search` tools.

A call keeps the same approvals, sign-ins, timeout, and retry settings as a
model call. The tool receives a call ID built from the program's call ID and
the request index. The program reads raw JSON before model projection.
An authored `outputSchema` validates the raw result. Each host input and
output is limited to 16 KiB. Calls that use a shared sandbox run serially.
When a program stops, its open questions and sign-ins are withdrawn. A
later call can start a fresh sign-in for the same connection.

The catalog excludes client-completed tools, provider-managed tools, task
controls, resumable agents, `workflow()` tools, and tools that end a turn.
Use `ctx.agent` for a one-shot child. `tools: true` requires execute mode.

### Differences from eve

Code mode runs on the native harness. Search covers the current offered
catalog, and connection tools keep teve's catalog wrappers. Programs use
teve's smaller limits, including its 15-minute deadline across durable waits.
A confirmation prompt uses the existing select display. A specialist
disabled with a same-name `disableTool()` file is removed from the catalog.
A call beyond `maxSubagents` fails the program even if the program catches
the error. Uncaught guest errors report the message without a source line
number. `ctx.sleep()` accepts up to 900 seconds.
