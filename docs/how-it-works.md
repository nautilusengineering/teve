# How teve works

## A session is one workflow

Every conversation is one Temporal workflow of the type `agentSession`. The workflow ID is `teve:<agent>:<session>`, so the same session name always reaches the same conversation.

The workflow holds the messages and waits for the next one. A message arrives as a Temporal Update. Each batch of new messages starts one turn. A turn is one AI SDK `streamText` call that runs inside the workflow. In a turn, the model answers, calls tools, reads the results, and answers again, up to `maxSteps` model calls. When the turn ends, the workflow waits for the next message. It needs no process while it waits, and the session ends after `sessionTimeout` without a message.

Temporal records every model call and every tool call as an activity. If the worker stops in the middle of a session, another worker replays the recorded results and continues from the same point. Nothing in teve stores session state outside Temporal.

## Why an edit applies without a restart

One workflow runs every agent, and that workflow never imports your agent files. At the start of each turn it calls the `loadAgent` activity, which returns the agent as data: the model ID, the instructions, and each tool's name, description, and JSON Schema. A tool's `execute` function stays in the worker and runs in the `runTool` activity.

Two things follow from that design.

An edit applies to the next message of an open session. `teve dev` watches the agent directories and rebuilds the changed files with esbuild. The activities read the rebuilt version on their next call. The worker keeps running.

An edit also cannot break an open session. Temporal replays a workflow by running its code again against the recorded history, and it fails the workflow when the code no longer matches. Your agent files are not workflow code, so no change to them can cause that failure. A session that started under last week's instructions continues under this week's.

The same guarantee does not cover teve's own workflow code. See the limits below.

## How a dynamic definition runs

An agent's file can export `defineDynamic` with a function, and teve then builds that part of the agent for each turn. The function runs in the worker, in the same `loadAgent` activity that returns the agent as data. The workflow passes the activity what the function may know: the turn's ID, the sender of its message, the channel, and the time. The function's result is in the activity's result, so the workflow reads the model, the instructions, and the tool list of the turn from its history like any other agent.

A tool's `execute` function cannot be in that result. The `runTool` activity therefore builds the agent again, for the same turn, and takes the function from there. The registry keeps the agent that it built for a turn, by session and turn, so the two activities of one worker run the dynamic functions once. A tool call that another worker takes runs them again on that worker.

`ctx.memo` keeps its results in the registry too, by session, file, and key. They are in the worker's memory and in no history. A restart or another worker runs the callback again, which is why the callback must have no side effect.

The functions run once for a turn, where eve runs them before every model call. One activity for a turn is what teve had before, and a function that ran before every model call would be one more activity for each of them.

An opted-in tool call carries the offering's snapshot ID, source, revision, and declaration version. The version covers the schema, execution settings, output mode, authored source file digest, and the source's memo values. The version for `load_skill` also covers the skill catalog. A cold worker rebuilds the named source against the frozen frame and recorded memos before it validates input. After a deploy, an unchanged tool can execute with its recorded offering. A changed offering fails before execution. Transient snapshot lookup and callback failures follow their activity retry policies. Claude Code receives the recorded turn manifest directly.

For step cadence, `loadAgent` records a static baseline. Each ordinary model call runs one `resolveModelStep` activity with the next request's unmarked conversation. The activity records changed settings, tool declarations, and memo keys. If the revision changes, it resolves from the new code with an empty memo bank. The workflow applies the delta and replaces the AI SDK tool map before the SDK builds that step's tool table. It reuses the stream for steering and parallel tools. The provider's retries reuse the prepared step. The workflow unmarks the preceding prompt before it applies the current model's cache profile and resets compaction measurements when that profile or model changes.

With explicit cadence, the workflow freezes the opening conversation and sender before it calls `loadAgent`. The worker reads that snapshot through a query scoped to the exact run. The activity resolves definitions through `AgentRegistry.resolve()` and records the manifest and a bounded memo bank. At continue-as-new, the session carries the memo bank and its revision. The revision hashes the agent bundles, static instruction and skill content, and the project lockfile when present. An opted-in project without a lockfile must set `TEVE_DEPLOYMENT_REVISION` to a shared immutable release identifier.

An authored `prepareStep` uses the same `resolveModelStep` activity before each request. The workflow filters the offered declarations before it sets the final tool's cache breakpoint. Appended user text stays out of the next request and the session conversation. If the SDK can continue and the built-in stop rules allow it, `stopModelStep` records the result of an authored `stopWhen`.

The opening manifest records the run's history size for the budget check. The workflow adds the recorded step results and their estimated event overhead to that size. When the estimate reaches the run budget, the session continues as new at the next idle boundary. The current memo bank and its revision survive within the carry cap. The run-scoped frames and tool offerings expire after their work settles. Activities read the conversation and completed steps in pages, which stay out of history.

## How a session compacts

The AI SDK calls `prepareStep` before every model call of a turn, with the messages that it is about to send. teve's `prepareStep` runs in the workflow. It counts the tokens of those messages, and when the count is over the agent's threshold, it compacts them and returns the compacted messages. The AI SDK sends them on this model call, and builds the later calls of the turn on them.

The count needs no tokenizer. Every model call reports its input tokens, and the workflow keeps the last report with the number of messages that the call had. The count for the next call is that report plus an estimate of the messages since. The first call of a session has no report, and its count is all estimate.

An estimate is four bytes of JSON for a token, which is not what a provider counts. The workflow therefore also keeps the ratio of the provider's count to the estimate of the same call, with the instructions and the tools in both. It multiplies every later estimate by that ratio, and it turns the provider's limits into estimates with it when it picks the messages to keep.

The summary is a model call of its own, through `generateText`. The `invokeModel` activity runs that call and does not stream, so the summary's text is in the workflow's history and not in the session's stream. The code that picks the kept messages and writes the prompt is adapted from eve's, and it is workflow code: it has no clock, no random value, and no I/O, and a replay makes the same compacted messages from the same history.

When the turn ends, the workflow replaces its conversation with the compacted messages and what the model answered after them. A turn that fails leaves the conversation as it was, as it does without compaction.

With `backgroundThreshold`, the same summary runs beside the turn on a copy of the messages. The workflow remembers which messages the copy had. At `threshold`, it checks that the conversation still starts with those messages, and only then puts the summary in their place. This one check covers a clear, a failed turn, and any other change to the earlier messages. A cancel of the turn that started the summary also cancels the summary. The workflow does not continue as a new run while a summary is being written, unless a dynamic budget requires it. A finished summary is part of the carried state when it has at most 256 KiB.

A session that started before this version has no compaction until it continues as a new run. Temporal's `patched("compaction")` says whether a run started with compaction, and a run that did not replays exactly as it ran.

The worker looks up the context window in the `loadAgent` activity, from the AI Gateway's public list of models. It asks the Gateway once an hour, and only when the Gateway resolves the project's models.

## How a model call gets cache breakpoints

eve decides in its model profile, `harness/model-profile.ts`, whether the calls of a model get Anthropic cache breakpoints. It places them with the functions in `harness/prompt-cache.ts`. teve copies both files from eve unchanged, to `src/vendor/eve/harness/`, and `src/prompt-cache.ts` calls them where eve's session engine does.

The model profile reads the provider's name from a model instance. The workflow has no instance. It has the model's ID, and the activity of each call resolves the ID to the provider's model. So the `loadAgent` activity asks the worker's provider for the model, runs eve's profile on it, and returns the result with the agent as `modelProfile`. The profile is in the activity's result, so a replay reads the same profile from the history.

The workflow then marks each model call of a turn:

- The tools and the instructions get their breakpoints once, when the turn calls `streamText`.
- `prepareStep` marks the conversation before each model call, with eve's `applyConversationCacheControl`.

The breakpoints reach Anthropic with no code of their own in the model activity. The workflow sends the AI SDK's call options to the activity as the activity's input. A breakpoint is a `providerOptions` field on a tool or on a message of those options, and it is plain JSON, so Temporal's payload converter keeps it. A run against Anthropic's API on 2026-11-23 saw `cache_control` on the last tool, on the system block, and on the two marked messages of every request.

The AI SDK gives `prepareStep` the messages of the model call before, with that call's breakpoints. Each call would then add two more, and Anthropic refuses a request with more than four. So `prepareStep` maps each message that it marked back to the message that it was, and marks only the messages of the call that it prepares. The session's conversation holds the messages without breakpoints.

A change to an activity's input changes no command of the workflow, so these changes need no `patched()`. A session that an earlier version loaded the agent for has no `modelProfile`, and its calls stay as they were.

## How a session keeps its cache warm

Anthropic drops a cache entry 5 minutes or 1 hour after the last request that wrote it or read it, and a read starts that time again. A session of an agent with `modelOptions.promptCacheKeepWarm` uses that. While it waits for a message, it sends its prompt again shortly before the entry expires, in a request that has no room for an answer.

### Where the request comes from

The session's workflow sends it. The workflow has what the request needs: the conversation, the agent that the last turn loaded, and a timer. It builds the request with the code that builds a turn's model calls. One function in `src/workflow.ts`, `modelCall`, returns the instructions, the tools, the provider options, and the request for a structured answer, each with its cache breakpoint. A turn passes them to `streamText`, and a keep-warm request passes them to `generateText`. The conversation gets its two breakpoints from the same `applyConversationCacheControl`.

From there the request takes the path of a turn's model call. The AI SDK turns it into call options inside the workflow, the workflow sends the options to the model activity, and the worker's middleware and `@ai-sdk/anthropic` write the request body. A request that another piece of code built in the worker would have to copy all of that, and one byte of difference before a breakpoint reads nothing from the cache.

A keep-warm request differs from the model call before it in four places:

- **It has no stream.** Anthropic refuses `max_tokens: 0` with `stream: true`. `generateText` runs in the `invokeModel` activity, which publishes nothing, so the stream's `model` topic gets no part of the request.
- **Its conversation ends with the last message of a user or of a tool.** Anthropic refuses a request whose last message is the assistant's, also with `max_tokens: 0`. The assistant's last answer was in no request yet, so the cache has no entry for it. The session's next model call writes it.
- **Its `max_tokens` is `0`.** The AI SDK takes no output limit below 1. The workflow asks for a limit of 1 and marks the call with a provider option of teve's own, `teve: { keepWarm: true }`. The middleware in `src/request-body.ts` reads the mark, takes it out of the options, and sets `max_tokens` in the request body with the provider's `transformRequestBody` hook, as it does for the key order of a schema.
- **Its tools have no `eager_input_streaming`.** `@ai-sdk/anthropic` gives each tool of a streamed request that field. On 2026-11-23, a request without the field read the whole entry of a streamed request at Anthropic's API, so the field is no part of what Anthropic caches.

A turn that answered with `structuredOutput: "provider"` sent a schema as `output_config.format`. Anthropic refuses `max_tokens: 0` with a format. On 2026-11-23, the same prompt without the format read nothing and wrote a second entry of the whole prompt, so the format is part of what Anthropic caches. The keep-warm request of such a session therefore keeps the format and has `max_tokens: 1`. The model writes one token, `{`, and nothing reads it. `generateText` would try to read it as the answer, so the workflow gives the call an output that parses nothing.

For a model that is not `@ai-sdk/anthropic`'s at Anthropic's own API, the `loadAgent` activity leaves `cacheKeepWarm` out of the agent, and the session sends no request. If a marked call reaches the middleware for such a model anyway, the middleware answers it itself with no tokens, and no request leaves the worker.

### When the request goes out

The workflow keeps one record for this, in `warm`: the agent and the turn of the last model call, the schema of that turn's answer, the time of the session's last request to the provider, and the time at which the wait began. `onStepEnd` sets the record after each model call for which the provider reported tokens read from the cache or written to it, with the time at which `prepareStep` prepared the call. A model call that failed sets nothing, and neither does a call whose prompt the provider did not cache. A request after such a call would find no entry and write the whole prompt. On 2026-11-23, an earlier build set the record before the model call. A turn of a real session failed before its call, and the request that followed wrote 136,871 tokens. A clear removes the record.

`nextMessage` waits in steps for a session that has the record. Each step ends at the earliest of three times: the session's timeout, the idle stop of its sandbox, and the next keep-warm request, which is due `interval` after the last request. A request that read the cache moves the time of the last request forward. The requests end in four cases, and each publishes `keep-warm.ended` on the stream's `cache` topic:

- **`idle-limit`.** The next request would come later than `maxIdle` after the end of the last turn.
- **`missed`.** A request read nothing. The entry was gone, or the prompt was not the one that the cache holds. That request wrote the prompt again, so the next one would read it and go on. The session stops all the same: an entry that no turn asked for is not worth a read every 50 minutes, and a request that never matches would otherwise write the prompt once and read it for a day.
- **`expired`.** The request is due, and the session's clock says that the entry is older than the cache keeps it. A worker that was down for two hours gives this result. A request then would be the cold start that the option exists to avoid, paid for a message that may not come.
- **`failed`.** The activity failed three times. The activity also has to finish within the rest of the entry's lifetime, so a request that waits in the task queue does not go out late.

A message that arrives while a request runs cancels the request's scope and starts its turn. The turn sends the prompt itself.

### What a request adds to the history

One request adds eleven events to the run's history: a timer that starts and fires, the three events of the activity, and two workflow tasks of three events each. The activity's event holds the call options, which include the whole prompt, as the event of each model call of a turn does. A session with a prompt of 1.3 MB that waits for a day on the 1-hour cache would add 28 such events, about 36 MB, and Temporal ends a run whose history passes 50 MB.

So a session that waits continues as new by the same rule as after a turn. After each request, the workflow reads `continueAsNewSuggested`, and it continues as new when no message from an update waits. The next run gets the record in `carried.keepWarm`. It takes the session timeout and `eventHistoryBytes` from the agent in the record, because it has had no turn of its own, and it goes on with the wait from the time at which the wait began. `test/keep-warm-continue.test.ts` runs a session that continues as new several times between two messages, on a server that calls a history long after 40 events.

### Why no `patched()`

The workflow waits in steps only for a session that has the record, and only a model call of an agent with `cacheKeepWarm` creates it. That field is in the result of `loadAgent`, which is in the history. A session from an earlier version, and a session whose agent has the option off, runs the lines of `nextMessage` that it ran before: one timer for the whole timeout. `test/replay.test.ts` replays three runs of a session from the commit before, and six runs of a session of this version with a model call that used no cache, requests, a clear, a miss, and a failure.

A session that is open at an upgrade needs nothing. Its next turn loads the agent with the option, and its requests start when that turn ends.

The other direction does not work. A worker of the commit before replayed the first run of the session of this version, which has no request, and failed the other five with a nondeterminism error. After a rollback, such a session's workflow task fails until a worker of this version takes it again. End the session with `endSession` and start a new one.

## How provider options reach a model call

The loader reads `modelOptions.providerOptions` from `agent.ts` and puts it into the agent's manifest. The `loadAgent` activity returns the manifest, so the options are in the session's history. The workflow passes them to `streamText`, and to the `generateText` call that writes the summary of a compaction, as eve does. `src/prompt-cache.ts` merges them with the cache option of the call, with eve's `mergeGatewayAutoCaching` and `omitGatewayAutoCaching`.

The options are plain JSON in the input of the model call's activity, like a cache breakpoint. They change no command of the workflow and need no `patched()`. An agent that an earlier version loaded has none, and its calls stay as they were.

A run against Anthropic's API on 2026-11-23 saw `output_config.effort` as `"low"` in the request of an agent with `{ anthropic: { effort: "low" } }`.

## How the model and the tools run

An approval policy runs in a worker activity. The manifest records the approval flags and binds a call to its offered tool revision. The worker validates the input, evaluates the policies, and fingerprints the validated input against the turn and the offering. A human decision is rechecked before dispatch. Execution checks the same offering and fingerprint at each inline sign-in phase, so the resumed call keeps its approval and only the offered executable can run.

A client tool shares the pending interaction map with approvals. The message Update validates tool declarations before accepting them into history, and the opening compaction estimate includes their schemas. After input validation and approval, the workflow opens the client interaction and starts a 15-minute wait. A claim Update stores a digest of the client's secret. The pending Query reports whether the call has a claim to the requester. The dev chat keeps its secret in session storage for its tab. A result Update checks the requester, the claim, and the declared output schema before settling the interaction. The workflow publishes the client view and gives the model its own view of the result. A cancelled or expired interaction releases the wait, and the workflow can continue as new after the turn ends.


The worker resolves each model ID with `provider` from `teve.config.ts`. Inside the workflow, the AI SDK calls a model object from `src/workflow-model.ts`. The model object runs the provider call in one of [the model activities](#the-model-activities), so the workflow stays deterministic and the API key stays in the worker.

A model call retries up to three times. After the third failure the turn ends with a `turn.error` event and the session stays open.

The AI SDK's warnings about a model call go to the worker's log. `teve start` prints them. `teve dev` does not, so that they stay out of the chat.

Three of eve's tools do not run in an activity, because an activity can start no timer, cannot end a turn, and cannot wait for a person. The workflow runs `sleep` as a Temporal timer, stops the turn after a `no_reply` call, and waits for an `answerQuestion` update after an `ask_question` call. The agent's manifest marks these tools, so a session from a version without them replays as before.

A tool does not retry unless its definition sets `retries`. A tool that sends an email or charges a card then never runs twice unless the model asks again. When a tool fails, the model receives the error message and decides what to do. Temporal can still run an attempt twice in one case: the worker stops after the tool did its work and before Temporal recorded the result. Give a tool with a side effect an idempotency key, such as `${ctx.sessionId}:${ctx.callId}`.

A tool reads its turn and the sender of the turn's message as `ctx.session`. The workflow knows both, and the tool runs in an activity. So the workflow puts them in the input of the `runTool` or `runSandboxTool` activity when the call starts, as it does for a call of a connection. It reads the sender at that moment and not at the start of the turn, because a message that joins the turn brings its own sender. The session also keeps the sender of its first message, which is `ctx.session.auth.initiator`, and passes it to the next run when it continues as new.

The new field changes what an activity receives and not which activities the workflow starts. Temporal compares the kind and the order of a workflow's commands with the history, and not an activity's input. A session that was open before this version therefore replays with no `patched()`.

## How code mode runs one program step

A recorded `workflow()` tool manifest enables the driver. The driver calls the worker's `runWorkflowProgramStep` activity. It runs JavaScript in the pinned `run@2.1.12` QuickJS interpreter and returns progress, console logs, and either a result or a batch of host requests with a continuation.

The driver checks the continuation and reserves history space before dispatching
a batch. It runs durable timers, uses the existing question path, and admits
one-shot sessions through the delegated task runtime. Each child closes on
settlement and its record leaves the task table. It resumes the activity
with one outcome per request index. When the manifest enables `tools: true`,
the worker exposes the offered catalog to the guest. The workflow dispatches
each request through `toolRuns` with the original offering reference and the
turn's requester. Approvals and sign-ins finish before dispatch resumes.
The driver returns the raw result to the guest. Sandbox activities wait for
the preceding sandbox activity to finish and apply its state changes.

Temporal history records the continuation,
host effects, and resume input. A replacement worker reuses the recorded
results. If the interpreter is busy, the activity backs off for up to 12 seconds.
If the interpreter stays busy, Temporal retries with the same continuation and
host outcomes.

Background programs use turn-local task records. Foreground programs stop
on steering. Turn cancellation and failure stop both modes and close their
children. The driver never carries a live program into a new session run.

Each program can make up to 16 host calls, four per batch, within 15 minutes. A step allows up to 2 seconds of guest CPU time, 10 seconds of wall time, and 64 MiB of guest memory. The activity caps the step envelope and continuation at 256 KiB each.

The activity signs the continuation with `TEVE_CODE_MODE_SIGNING_KEY`.
During rotation it also verifies signatures made with
`TEVE_CODE_MODE_PREVIOUS_SIGNING_KEY` when set. A resumed step signs its
next continuation with the current key. The activity rejects a continuation
from a different runner version. The token is readable and carries the
program's replay data, so keep credentials and file bytes out of that data.

## How a turn runs in Claude Code

An agent with `harness: "claude-code"` hands its turns to Claude Code. Claude Code is no model endpoint. It is a whole loop that calls the model, runs tools, and keeps its own conversation, so it cannot stand behind the `provider` of the project config. The session workflow therefore starts one activity for the whole turn, `runClaudeCodeTurn`, in the place where it calls `streamText` for teve's own loop. Everything around the turn stays in the workflow: the messages that wait, the channel, the cancel, and the session's timeout.

The design is adapted from Vercel's [durable-harness](https://github.com/vercel-labs/durable-harness), and three choices differ from it.

**Claude Code runs in the worker, with none of its own tools.** durable-harness runs Claude Code in a sandbox and gives it no credential. A proxy outside the sandbox adds one to each model call. A sign-in to a Claude plan cannot go that way, because Claude Code itself must hold the token. A token in a sandbox is a token that a command of the model can read. So the activity starts Claude Code in the worker with `tools: []`, which leaves it nothing to run on the worker's disk. The agent's tools reach it through an MCP server inside the activity. teve's sandbox tools already reach the session's sandbox from the worker, so the model's commands still run in the sandbox.

The MCP server comes from the MCP package that the Agent SDK installs, and not from the SDK's own `tool()` helper. The helper takes a zod shape, which cannot say every JSON Schema. A tool whose input is an object with any keys would get `{}`. The server gives the model each tool's JSON Schema as it is.

**The session workflow is the log.** Claude Code writes its conversation to a transcript file, and the Agent SDK hands each line that Claude Code writes to a store. teve's store sends the lines to the workflow in a signal named `claudeTranscript`. A signal is the right primitive here: the lines go one way, and they are in the session's history when the call that sent them returns. Before Claude Code starts, the activity reads the transcript back with a Query, which records nothing. The Agent SDK then gives Claude Code the transcript, and Claude Code resumes. No worker's disk holds anything that a turn needs.

**The workflow runs the tool calls.** When the model calls a tool, the MCP server's handler sends the call to the workflow in an Update named `claudeTool` and waits for the outcome. The workflow runs the call with the same code as for its own loop. A tool of the agent is still an activity with its own timeout and retries, `sleep` is still a timer, and `ask_question` still waits in the workflow. The ID of the Update is made from the ID of the model's call, and the workflow keeps the calls of the turn by that ID. A call that arrives a second time gets the outcome of the first. The handler sends one call at a time, because a workflow takes few Updates at once.

Two rules order the signal and the Update. Before the handler sends a call, it waits until the workflow has the transcript line in which the model made the call. A turn that resumes then always finds a call that the session ran in its transcript. And each attempt of the activity first sends an empty batch of lines with its attempt number. The workflow takes nothing from an attempt with a lower number from then on, so an attempt that Temporal replaced cannot add a line or start a call after the new attempt has read the transcript.

A cancel needs one more step. The workflow acts on a cancel at once: it stops the call that runs and answers the Update. Temporal tells the activity of the same cancel a few seconds later, with the reply to a heartbeat. In between, a model could read the result of the stopped call and end the turn as if nothing had happened. So the outcome of a stopped call says that a cancel stopped it, and the activity then waits for Temporal's cancel and gives the model nothing more.

**A message joins the turn with the outcome of a tool call.** Claude Code reads its input while a turn runs, and it takes a message that arrives then into the turn. After the tool calls of a model call, it gives the model the message with their results. The workflow cannot send the message to the activity, because an activity receives no signal. The activity does ask the workflow for the outcome of every tool call. So the workflow keeps a message that arrives during the turn and returns it with the outcome of the turn's next tool call. The handler writes the message to Claude Code's input, waits until the Agent SDK has taken it, and then returns the call's result. Claude Code therefore holds the message when the tool calls of that model call end. The message ends a `sleep` and withdraws a question at once, as in teve's own loop, so the result of that call is the one that carries the message. It ends every later wait too until the transcript has it, because a model can ask for several tools in one answer.

durable-harness writes a message to Claude Code when the message arrives. teve would need a Query that the activity polls for that, or an Update that stays open for the whole turn, and a workflow takes few Updates at once. Claude Code gives the model a message only after a tool call, so the outcome of the call is early enough.

The transcript says when the model has the message. Claude Code writes a message that it took into a turn as a `queued_command` attachment, which names the message's ID. When that line reaches the workflow, the workflow adds the message to the conversation and publishes `message.user`, and the message's sender gets the outcome of the turn. A message that no line names when the turn ends starts the next turn. The model called no further tool then, or Claude Code stopped first.

Claude Code can still hold a message when its turn ends, for example when the turn reaches `maxSteps` right after the call that carried the message. Claude Code then starts a turn of its own for the message, in the same process. The result of a turn lists the messages that the turn read, so the activity knows that Claude Code owes an answer. It keeps the input open, and it returns the answer to the message as the answer of the session's turn. Claude Code starts one turn for all the messages that it holds, and the user line of that turn has the ID of the last one. The workflow therefore counts the messages that the activity had before that one as read too, and the activity returns the IDs that the result named. After a result that is an error, the activity stops Claude Code at once, and the message starts the next turn of the session.

### What happens after a worker stops

Temporal starts the activity again when its worker stops or when Claude Code exits. The new attempt reads the transcript and finds one of three states.

- The message of the turn is not in the transcript. Claude Code never read it, and the attempt sends it.
- The transcript holds the turn to its end. The worker stopped after Claude Code wrote its answer and before the activity returned it. The attempt returns that answer and starts no Claude Code.
- The turn stopped in between. The attempt resumes Claude Code and sends a note in the place of the message.

Claude Code answers a call that had no result with "interrupted" when it resumes, because it cannot know more. The workflow does know. It ran each of those calls itself, so the note says for each call that it completed with a result, that it failed with an error, or that it never started. A call that still runs finishes first. The model continues from there, and no tool runs twice.

### Why a long conversation gets a summary

A session ends a conversation in Claude Code for one of two reasons, and it continues the conversation in a new one that starts with a summary.

The first reason is the model's context. The turn's activity returns how many tokens the input of the turn's last model call had: those that the model read anew, those that it read from the cache, and those that it wrote to the cache. That is what the model's context holds. When the count reaches the agent's `compaction.threshold` of the model's context window, the turn asks for a summary before it ends, with the request that teve's own compaction uses. The worker looks the window up as it does for teve's own loop, and the session takes 100,000 tokens when nobody knows the window.

The second reason is the transcript. Claude Code compacts a conversation for the model, and it never shortens the transcript. A session carries the transcript to its next run when it continues as new, and Temporal limits the input of a run to 2 MB. So a transcript of 1 MB ends the conversation in Claude Code, whatever the model's context holds. A worker with External Storage keeps the input of a run in its store, and the limit is 8 MB there. The worker tells the session which of the two applies in the agent that `loadAgent` returns, so the limit is in the session's history and a replay decides with the same one. The session counts the lines that it keeps. The Agent SDK can hand over a line twice, and the second copy adds nothing.

A summary can fail. The turn that asked for it still ends with its answer. After a summary for a full context, the conversation goes on in the same session of Claude Code, and the next turn asks again before it ends. After a summary for a long transcript, the session does not continue as new while the long transcript waits, and the next turn asks for the summary before it starts.

A run that started before a session measured the model's context replays as it ran: it summarizes at 1 MB of transcript and for nothing else. The session's next run decides as described here. `patched("claude-transcript-limit")` marks the difference, and only a session on Claude Code records the marker.

### Why open sessions replay

The new code runs only for an agent whose manifest names a harness, and no history from an earlier version has such a manifest. Only the activity of a Claude Code turn sends the new signal and the new Update, so no such history has either of them. A session that was open before this version therefore replays with no `patched()`.

A turn in Claude Code takes a message while it runs only when `patched("claude-steer")` is true. The workflow asks at the start of each such turn. A turn from before this behavior has no marker in its history, so it replays as it ran, and a message that arrived during it starts the next turn. Temporal's SDK answers false for a missing marker only during a replay, and it does not keep that answer. So the first turn that a worker with this behavior starts records the marker, in the middle of the run, and that turn and every later turn take messages. An open session needs no new run for this.

A session keeps the harness of its first turn, because one loop cannot read the conversation of the other. The session passes the harness to its next run. A run that an earlier version continued carried none, and it stays on teve's own loop.

### How an approval waits

The workflow keeps each open approval by interaction ID and suspends its tool executor on a Temporal condition with a 24-hour timer. The same workflow run retains the offered tool until its call finishes. The workflow acknowledges the originating message at `turn.paused`. Covered calls also publish the legacy tool events for direct readers. The HTTP translator projects the interaction lifecycle once. It accepts answers through the short `respond` Update, and the read-only `pendingInteractions` Query lists open cards after reconnect.

A response Update checks the original requester and the answering principal. A custom response policy runs in a bounded worker activity. The workflow then rechecks the whole batch and commits its decisions together. Cancellation settles pending requests and cancels the turn scope. The executor rechecks the policy and offering before it starts. Continue-As-New occurs between turns and carries recent response receipts and `once()` decisions.

Manifest flags recorded by `loadAgent` or dynamic step resolution enable these commands. Histories without approval flags keep their original tool and question paths. The replay fixtures cover a pending legacy question and a resumed approval after a worker restart.

## How a message finds its answer

A message is a Temporal Update named `sendMessage`, and every message has an ID that its sender chose. The update returns when the turn for that message stops, with the answer, an error, or a question. A Slack adapter that needs only the final text can wait for that result and read no stream.

`sendMessage` in `@nautilusengineering/teve/client` also wants the tool calls and the text as they happen, so it reads the stream. It skips forward to the `message.user` event that carries its own ID, and yields from there. A caller therefore never receives the end of a turn that was already running when its message arrived. An earlier version sent a signal and read the stream from where it stood, and the sender of a second message received the first turn's answer.

A question works the same way. `ask_question` publishes a `question.asked` event and waits in the workflow. The update of the message returns the question. The answer arrives as a second update, `answerQuestion`, and that update returns where the turn stops next. A validator in the workflow refuses an answer to a question that no longer waits, before Temporal records the update.

Three rules keep the updates safe across a continue-as-new, where Temporal starts a new workflow run for a long session:

- A message from an update waits in the workflow together with its sender's call, and that call cannot move to a new run. The session continues as new only when no such message waits.
- Every update of a turn returns before the session continues as new.
- Temporal can deliver an update a second time to the new run. The session keeps the results of its last 32 updates and returns the first result again, so no message runs twice.

The new run carries the stream items of the last turn. If a task session clears the conversation before the next turn, the new run also carries the cleared turn when its encoded stream items fit within 128 KiB. A subscriber can then read the task and interaction settlements that the previous run published before the clear completed.

The stream holds each part of each model call, and every item of a long session would pass Temporal's payload limit. The session events of the turns before the last one, such as messages, tool calls, tool results, and the end of each turn, are a small part of the stream. An agent with `eventHistoryBytes` keeps the newest of them: the run carries them in `history`, each with its offset, and the `events` Query answers from them before it reads the stream. The oldest events go when the kept events pass that number of bytes.

## How a message joins a running turn

A message with `clientTools` marks a boundary in the inbox. The workflow takes the messages before it as a batch, then takes the declaration-bearing message alone. The native loop adds its declarations to the model catalog after validating the agent's tools. A later dynamic step checks its resolved catalog again. The temporary catalog goes out of scope when the turn ends, and the session skips keep-warm for that turn.

A message that arrives during a turn joins that turn, unless its sender chose the `queue` policy. The AI SDK has a queue for such messages, which it calls steering. The workflow creates one queue for each turn and passes it to `streamText`. The update handler of the message puts the message in the queue and waits.

The AI SDK takes the messages from the queue before its next model call, and each step reports the messages that it took. The workflow adds them to the conversation at that place, so the conversation has every message in the order in which the model read it. When the turn ends with no further model call, the queue returns the message, and the message starts the next turn.

All of this is workflow code. The queue is in the workflow's memory, an update is in the workflow's history, and a replay puts the same message in the same step.

A `sleep` and a question both wait on a condition that a new message also satisfies. That is how a message ends a `sleep` early and withdraws a question. A message whose text answers the question never reaches the queue. The update handler runs eve's `answerFromText` on it, and a match is the answer.

## How an answer reaches another session

A message with `replyTo` names a session that gets the answer of the message's turn. The session that ran the turn sends the answer itself, when the turn has ended and its channel has the turn. No second workflow watches the turn, and nothing reads the session's stream for it.

The send is an activity, `sendToSession`. A message is a Temporal Update, and a workflow can send no Update to another workflow. A workflow can send a Signal, but a Signal cannot start a session that has ended, and a message from a Signal has no ID. The activity sends the `sendMessage` Update with Update-With-Start from the worker's client, as a schedule with a fixed cron does for its prompt. The ID of the message is the ID of the first message with `:reply` after it. Temporal runs a failed activity again, and the other session answers that ID once.

The answer must not disturb the session that gets it. A message that arrives while a question waits is the answer to the question, and a message with the `queue` policy ends a `sleep`. So the answer has a third policy, `idle`. The update handler puts such a message in a list of its own, and not in the list of the messages that wait for a turn. The conditions that a `sleep` and a question wait on read the other list, so they never see the message. The session's loop takes one message from the `idle` list when the other list is empty, which gives each such message a turn of its own after every message of a person.

The session continues as new only when the `idle` list is empty, for the reason that holds for every message from an update: its sender's call waits in this run.

The change has no `patched()` marker. A session sends an answer only for a message with `replyTo`, and it keeps a message apart only for the `idle` policy. A session from an earlier version has neither, and it replays as it ran. A worker of an earlier version refuses neither field. It runs a message with `replyTo` and sends no answer, and it treats `idle` as it treats `steer`.

## How the loader selects optional tools

The loader keeps the automatic sandbox tools when an agent omits `defaultTools` and has a sandbox. When `defaultTools` is `true`, the loader adds `web_fetch` and uses `DefaultSandbox` if there is no sandbox configuration. When it is `false`, the loader skips automatic sandbox tools. A same-name definition replaces an optional default, and `disableTool()` removes it.

The four sandbox exports carry a symbol that survives spreading the definition. The loader uses the symbol to select the default sandbox when the agent has no sandbox configuration. The explicit definitions return the raw result and project it separately inside the activity. Automatic `bash`, `write_file`, and `edit_file` use the legacy adapter; automatic `read_file` uses the same media-aware projector as `@nautilusengineering/teve/tools/read_file`.

The model activity translates the `web_search` descriptor into a provider tool. An early rejection can retry without search. The workflow remembers rejected tools and lowered output caps by model ID across Continue-As-New. Temporal resumes confirmed activity retries from their heartbeats. An attempt that ends without a report, such as one a worker restart interrupts, counts as one transient retry unless a provider tool may have run. Overflow compaction resubmits the same step with its spent retry budget. Provider search schedules no local tool activity.

## How a tool result reaches the client and model

When the turn manifest records `outputMode: "views-v1"`, the workflow requests both views. The worker executes the tool, runs its projector with the same sandbox handle, and then collects the sandbox patch. A projection failure gives the model an error and the client a completed result, so Temporal does not retry execution for that failure.

The workflow reserves the turn's remaining client and model byte budgets in the recorded order that activities complete. It publishes the client view as `tool.result.output`. The AI SDK receives only the model view, which is also what enters the session's conversation. On Claude Code, the workflow sends the model view through the existing bounded text bridge. An activity or manifest from before projection keeps its original result format.

### How tool files reach a model

The tool activity stages a declared file while the sandbox is open. It replaces matching client bytes, base64, or URLs with a descriptor before it serializes the result. The model's messages hold private artifact references. At the provider boundary, the worker verifies the reference and digest, then adds the bytes to that request. If the endpoint requires user files, the worker inserts them after the tool result group. The worker drops request, response, and raw stream diagnostics from successful tool-media calls. Provider errors retain their original type and message.

The compaction summary sees file labels. If compaction drops a file's tool result, the conversation retains a bounded list of references after the checkpoint. Continue-as-new carries the messages and an artifact lease flag. Separate caps trim dynamic memos, approval records, and idle task records without truncating the conversation. When a clear or compaction drops the last reference to a file, the store frees its quota. The file stays available to clients until its current lease expires. The worker renews the lease between turns and lets the store expire the objects after the session closes. The workflow ID and first execution run ID identify the same storage scope across continue-as-new and give restarted sessions a fresh quota. Delegated children have their own scope and close its lease when they exit.


## How a turn is cancelled

A turn runs inside a Temporal `CancellationScope` of its own. A cancel is a Temporal Update named `cancelTurn`. Its handler cancels the scope and returns at once. Temporal then rejects everything that the turn waits on inside the scope: the model call, a tool's activity, the timer of `sleep`, the wait of `ask_question`, and the wait for a sign-in to a connection. The turn's code unwinds as it does for a failed turn, and the session publishes `turn.cancelled` in the place of `turn.end`. Temporal's own agent harness stops work the same way, with a scope that the workflow cancels itself.

The session can also be cancelled as a whole, which is how `endSession` ends it. Both cancels arrive in the turn as a rejected promise. The session tells them apart by a flag that the Update's handler sets, and not by the kind of the error. A model call that a real provider aborts fails with the provider's own error, and Temporal does not report that error as a cancellation.

Some of the session's work must outlive a cancelled turn, so it runs in the session's scope. The Update handlers that take messages and answers run there. So does the activity that delivers a turn to its channel, because it has to tell the channel that the turn was cancelled. A turn that waits on a question or on a sign-in has no such activity when the cancel arrives. The session starts one, and the channel reads that the question or the sign-in was interrupted. The Chat SDK channel then takes the buttons off the question's card.

The turn waits for a model call to stop before it ends. The model activity publishes the model's text to the session's stream. If the turn ended first, the text that the call still wrote would land in the next turn's stream. So the activity has the cancellation type `WAIT_CANCELLATION_COMPLETED`.

Temporal tells an activity of a cancel in the reply to a heartbeat. A worker sends at most one heartbeat in each throttle interval, which is 30 seconds by default for an activity with no heartbeat timeout. `createTeveWorker` sets the interval to 2 seconds. The model and tool activities send heartbeats. When a heartbeat delivers cancellation, `ctx.abortSignal` fires in the tool on either harness. Teve waits for the activity to settle. Tool code must observe the signal to stop early. Tool activities have a 15-second heartbeat timeout. If a tool blocks the event loop long enough to lose its heartbeat, Temporal can retry it under the tool's retry policy. `endSession` waits 30 seconds on cancellation before it terminates a session, which can prevent workflow cleanup.

A reply's model call has a 30-second heartbeat timeout, so a dead worker cannot hold the turn. A summary's call has none, because 0.4.9 workers send no heartbeat for it.

After a cancel, teve keeps finished steps, including stopped tool calls with eve's cancellation result. The AI SDK discards an interrupted model call. The session tracks which step read each joined message so it can restore messages from unfinished steps. A step that starts after cancellation never calls the model. Its unread message returns to the inbox for the next turn. Histories without `patched("requeue-unread-steer-on-cancel")` replay the original behavior.

Here teve differs from eve. When the conversation then ends with a person's message, the session adds the user message `[The turn was cancelled before it finished.]`. Without it, the model reads two messages in a row and answers both, so the next turn also finishes the work that the person stopped. In a test on 2026-12-21, Claude Opus 5, 5.5, and 5.6 did that in 11 of 12 runs without the note and in none of 12 with it. A cancel after a finished step needs no note: none of those models went back to the stopped work.

A cancel is also a delivery in eve's stream, and eve's client follows each cancel to its end. The session therefore publishes something for every cancel. `turn.cancelled` names the cancel that stopped the turn. A cancel that stopped nothing gets an event of its own, `cancel.ignored`, which only the readers of eve's lines use.

## How a clear runs

A clear is a Temporal Update named `clearSession`. When no turn runs, its handler empties the conversation, publishes `context.started` and `context.settled`, and returns. When a turn runs, the handler cancels the turn's scope as `cancelTurn` does, and waits. The session removes the conversation after the turn has ended, and then the handler returns.

eve's clear does not wait for a running turn either. It cancels the turn, and the turn ends `cancelled`. teve follows that, so a clear always gets an empty conversation. A clear that waited for the turn would remove the turn's answer right after the person read it.

The clear keeps the session's stream offsets and its sandbox record. The clear runs within the current workflow run. A later continue-as-new can move the session to a new run.

The handler and its events add no command to the workflow. The clear's events go to the stream, which is workflow state. A session that was open before this version therefore replays with no `patched()`, and `test/replay.test.ts` replays a history from the commit before.

## How a file reaches the model

A Temporal workflow cannot record a file of real size. Temporal limits a payload to 2 MB, and a session's history would carry the file through every later replay. The session therefore keeps a reference to a file and none of its bytes.

A reference is a URL. An `https:` URL is its own reference. A file that only a channel can download, such as a Slack attachment, becomes a `teve-file:` URL that names the agent, the channel, and the channel's own reference to the file.

The AI SDK downloads a URL that the model cannot open, and it would do so inside the workflow, which has no network. The workflow passes `streamText` a download function that downloads nothing, so each URL reaches the model call as it is.

The model call is an activity in the worker. `createTeveWorker` wraps the project's provider with the middleware in `src/files.ts`, which runs in that activity. The middleware replaces each `teve-file:` reference with the file's bytes, which it reads with the channel's `fetchFile`. eve's code then checks the kind of the file from its bytes and decides whether the model receives it. The bytes go to the provider and to no payload that Temporal records.

## How output reaches the chat

The workflow owns an event stream from `@temporalio/workflow-streams`. The stream has two topics. `events` carries the session events: user messages, tool calls, tool results, and the end of each turn. `model` carries the raw stream parts of each model call, which the `invokeModelStreaming` activity publishes while the provider responds.

`sendMessage` and `answerQuestion` in `@nautilusengineering/teve/client` read both topics and yield them in order. The terminal chat prints what they yield. When a turn stops at a question, the chat prints the question and its options, and sends the next line as the answer. A web route would do the same.

Readers in teve avoid the library's `subscribe`, because each of its reads is an Update: Temporal accepts 2,000 for one workflow run, a reader of a streaming turn spends about ten a second, and messages, answers, and cancels are Updates too. `src/session-stream.ts` reads with the workflow's `streamItems` Query instead, which returns about 256 KB of items from an offset and records nothing. A Query cannot wait, so the reader asks again 100 ms after a read that found items. After an empty read it describes the workflow, which needs no worker, at a tenth of the time since the last item (100 ms to 1 s), and reads again once the history has grown. It follows continue-as-new to the latest run, and an offset before the run's first item reads from that item, as the library's poll does. It reads a closed run to its end, which makes a worker replay the history. A Query needs a worker to answer it, so while no worker polls, a read fails at its deadline or at once with "no poller seen"; the reader then waits and reads again, as the poll Update waits for a worker. The stream route aborts its reader when the client disconnects, and a turn read by `sendMessage` or `answerQuestion` aborts its reader when the send fails or the caller stops reading, since a generator's `return()` waits for its next item.

## How the browser chat works

The browser renders an approval from `interaction.opened` and shows the tool input from `call.requested`. It submits the selected option through the same `respond` operation as eve clients. The stream retires the controls with `interaction.settled`. The question composer keeps its existing behavior for `ask_question`.

The browser uses the same interaction events for a client tool. It reads the requester's descriptor through the pending route. Manual submission claims the call on that browser instance, then sends the result. A correction uses the original claim. Settlement closes the controls and aborts local requests still in flight.


eve's browser client starts a session with one request, sends each message with another, and reads one long response for everything that happens. teve keeps the client and writes the server.

A request becomes a Temporal Update. `POST /eve/v1/session` sends `sendMessage` with Update-With-Start, and an answer to a question sends `answerQuestion`. The route waits until Temporal has accepted the update, not until the turn ends, and returns the ID of the message. eve calls that ID the delivery ID.

The client then finds its answer in the stream by that ID. It reads from the fact `delivery.admitted` with the ID to the fact `delivery.settled` with the ID. A chat platform never needed those facts, so the channel code does not write them. `src/channels/session-lines.ts` adds them around the turn's events: the admission, the use, and the end of every message. A turn that stops at a question ends its message with the outcome `awaiting-input`, and the answer is a delivery of its own.

The same file says, for each turn, which turn came before it. eve's client shows the newest turn and the turns that it follows, so a turn that follows none starts the conversation over on the page.

A line's index names a place in the session's stream, so a client that lost its connection continues from its index and the route reads the stream from there. Line 0 says that the session started, and the line of the stream item at offset `n` is line `n + 1`. Most items give no line, such as the pieces of a tool call's input. The route writes a `position` record that moves the client's index past them, as eve's own server does for a line that it does not send.

The route cannot translate from the middle of a turn. A line needs what came before it in the turn, such as the text that has streamed so far. So the workflow records the stream offset at the end of each turn, and its `readFrom` query returns the last of those offsets at or before the offset that a client asks for. The query also returns how many turns ended before that offset, because a turn's ID is its number in the session. A client that reconnects during a turn makes the route read that turn again from its first item, and the route sends only the lines from the client's index on. A client that has every line of a session at rest makes the route read nothing again.

Reading less matters because a worker answers each read of the stream, and a read from the session's first item on every connection would send the whole stream each time.

The workflow takes the stream's items and length from two private fields of `@temporalio/workflow-streams`, because the library has no method that gives them to workflow code. An upgrade of the library that renames either field fails the type check, and one that changes an item's shape fails `test/stream-read.test.ts`.

The page itself is static files. `pnpm build` builds the React app in `ui/` into `dist/ui`, and `teve dev` serves those files, so a project that installs teve needs no React.

## How a channel runs

A channel has two sides, and teve runs them in different places.

The inbound side is a web route. A platform calls the route when a person writes. The Chat SDK checks the call and runs the handlers in your channel file, and `send` in a handler sends the `sendMessage` update with the channel's name and the thread. The message's ID is the update's ID, so a platform that delivers a message twice starts one turn. `receive` on the channel handler calls the same `send` with no web request, which is how your own code starts a conversation.

The outbound side is an activity, `deliverToChannel`. A session that a channel started runs it for each stretch of a turn: from the turn's first message to the place where the turn stops, and again from the answer to a question. The activity reads the session's stream as `sendMessage` does, and calls the channel's handlers, which post to the platform. The workflow waits for the activity when the stretch ends, so a turn's reply is on the platform before the next turn starts.

The handlers are eve's, unchanged. They expect eve's session events, such as `turn.started`, `content.delta`, and `interaction.opened`, and eve's tables of a session. teve's session has events of its own, and fewer of them. `src/channels/deliver.ts` turns each teve event into the eve events that say the same, and folds them into the tables with eve's own code. That translation is what lets eve's channel code run as it is. `scripts/vendor-eve.mjs` copies the channel and about 6,000 lines of eve's session protocol with it.

The session keeps three things about its channel between activities: the channel's own state, such as the thread and the cards it posted, the tables of the open turn, and its place in the stream. They live in the workflow, like the record of a sandbox, so any worker can run the next activity.

The activity sends a heartbeat with those three things after each event. If the worker stops, Temporal runs the activity again, and the new attempt continues from the last heartbeat. A reply that was streaming then continues in a second message, and that message ends with the whole reply.

## How the HTTP channel and the A2A channel run

The HTTP adapter records its approval capability when it sends a message. It uses the route's verified identity for answers and turn controls. The workflow keeps an approval wait in the same run and admits responses separately from messages. The NDJSON translator records one delivery for a response batch and keeps it out of the user transcript. To help a reader follow a just-approved turn across Continue-As-New, the workflow carries the previous turn's stream items when that extra turn fits in 128 KiB.

Neither channel has code in the worker. A request arrives at a route, eve's auth code decides whether the caller may call it, and everything after that is a call to Temporal.

`src/channels/host.ts` finds the route for a request and gives the route the arguments that eve gives one. Three of them reach sessions. `attachSession` returns a handle on a session with a known ID, `resolveSession` finds the session that a token names, and a third function creates a session. `src/channels/session.ts` writes each of them as a workflow start or a Temporal Update. For these two channels, that file is what teve has in the place of eve's session engine.

The HTTP channel in `src/channels/eve.ts` is teve's code, with eve's route paths and eve's `routeAuth`. The A2A channel is eve's code. About 2,000 lines under `src/vendor/eve/internal/a2a/` hold the protocol: JSON-RPC, the task states, and the Agent Card. That code reaches eve's session engine in three ways, and teve replaces each one.

For an ordinary message or clear, the HTTP channel replies when Temporal accepts the Update. A channel with approval or client tools uses the admission response to report validation failures before replying.

The first is the route arguments above.

The second is the owner of a context. eve keeps the owner in an attribute of its workflow run. teve puts the owner in the memo of the session's workflow when a route starts the workflow. Temporal returns the memo with the description of a workflow, so the check needs no worker. The memo also reaches the next run when the session continues as new, which `test/continue-as-new.test.ts` checks.

The third is the state of a task. eve's code folds the lines of a session's log into tables, and reads a task from the tables. teve has no log of eve's lines. `src/channels/shims/session.ts` translates the session's events into eve's lines on each read, with the translator of the browser chat.

That read does not go through the stream. The stream library reads with an Update, and Temporal accepts ten Updates at a time and 2,000 in all for one workflow run. A message is an Update too, so a session that has used them up can take no message. Three things about A2A make that reachable. A caller asks how a task stands as often as it likes. A read that waits for the next item stays in the session after its caller has left. And a read of the `events` topic alone still returns, empty, each time the model publishes a piece of text, which is about ten times a second.

So the workflow answers a Query named `events`, which returns the same events and records nothing, and every A2A read is that Query. A Query cannot wait. A request that waits for a task therefore asks again after a pause, which grows from 100 ms to 1 second while no event arrives. This is polling in the place of Temporal's own way to wait, the Update, and the limits above are the reason.

eve's lines carry the time of each fact, and A2A orders the tasks of a context by those times. The stream keeps no time for an item, so the workflow adds the time to each event that it publishes. `sendMessage` and `answerQuestion` in `@nautilusengineering/teve/client` remove the time again, and their callers get the events as before.

eve's A2A code calls two functions with a session ID and nothing else: the one that reads the owner, and the one that reads the lines. In eve, the session engine is reachable from anywhere. In teve, both functions need the Temporal client. The host therefore runs each route inside an `AsyncLocalStorage` scope that holds the client, the agent, and the channel. A response that streams is read after its route has returned, so the host runs each read of the body in the same scope.
## How a sign-in to a connection works

A connection's tool call can need something that only a person can give: a visit to a provider's page. The call then waits for a browser redirect that can arrive ten minutes later, on another machine. An activity cannot wait that long for a web request, so the wait is in the workflow and the work around it is in activities.

The model calls `teve__tool`, and the workflow runs the `runConnectionTool` activity. The activity builds eve's MCP client for the connection and asks the connection's `auth` for a token. With a token, it calls the server and returns the output. Without one, it returns the name of the connection and nothing else.

The workflow then does four things:

1. It makes an attempt ID and a random value, both with the workflow's own `uuid4`, so a replay makes the same two.
2. It runs the `startSignIn` activity, which builds the callback URL from them and calls the connection's `startAuthorization`.
3. It publishes a `signin.asked` event, returns the updates of the turn's messages with the sign-in, and lets the channel finish its stretch of the turn. A question takes the same three steps.
4. It waits on a condition with a timer: the callback arrived, or a message arrived, or the time ran out.

The callback route is the other end. The last part of the callback URL holds the workflow's ID and the random value. The route sends the `completeSignIn` update to that workflow, and a validator refuses the update unless a sign-in with that attempt and that value waits. Temporal records no refused update, so a stranger who guesses URLs leaves nothing in a session's history. The handler only stores the callback and returns, and the route answers the browser.

The workflow then runs `runConnectionTool` a second time, with the callback as input. The activity calls `completeAuthorization`, keeps the token in memory, calls the server, and returns the output together with how the sign-in ended. The workflow publishes `signin.settled` from that.

### Where the token is

The token exists in one place: the memory of the activity that asked for it. `getToken` and `completeAuthorization` run inside `runConnectionTool`, the MCP client sends the token from there, and the activity returns the tool's output. Temporal records an activity's input and its result, and the token is in neither. A test reads every payload of a session's history after a sign-in and finds no token.

The next call starts a new activity with an empty memory, and asks `getToken` again. The connection's `auth` is therefore the only store of tokens, as it is in eve, where the cache lives for one step.

The history does hold what the sign-in passed through the workflow: the challenge, the `resume` value of `startAuthorization`, and the parameters of the callback. With Vercel Connect, none of them is a secret. A definition of your own that uses PKCE puts its verifier and the one-time code there. Both are spent after the exchange, and a Temporal payload codec encrypts them if that is not enough.

### What is eve's and what is teve's

`scripts/vendor-eve.mjs` copies 17 files of eve for this, about 2,850 lines: the MCP client, the search behind `teve__search`, the rules for who a token is for, the callback page, the error classes, and the code that shows a sign-in in a chat. `src/connections/shims/eve.ts` stands in for eve's session engine around them. eve starts a sign-in at the place where a call finds that it needs one, inside a step, and its engine suspends the step. teve's shim throws an error that names the connection, the activity returns the name, and the workflow does the rest.

The two tools are the only way to a connection's tools, as in eve. A server lists its tools only for a person who has signed in, and the workflow builds a turn's tool list from the agent's files before anyone has. So the list has two tools that never change, and the model finds the rest with a search.

## How a dynamic schedule runs

A dynamic schedule is a Temporal Schedule, and teve keeps a schedule nowhere else. The Temporal Schedule holds the timing. Its action starts a workflow, and the argument of that workflow holds the rest: the schedule's name, eve's timing expression, the payload, and who created the schedule. A read of a schedule is a describe of the Temporal Schedule, and an update replaces the argument.

### How the model manages a schedule

A file in `schedules/` gives the agent eight tools. The session workflow runs each call in the `runTool` activity, like a call of a tool of your own.

The tool calls eve's schedule client, which is eve's code. The client runs the definition's `scope` and `preparePayload`, wraps the payload with the creator's identity, and calls the definition's provider. The client reads the caller from a context that the activity fills for every tool call: the sender of the turn's message, the session's ID, and the session's channel. The workflow already passes these to the activity for a dynamic definition.

The provider is teve's code, in `src/schedules/temporal.ts`. It needs a Temporal client, and an activity has the worker's client. The activity puts the client in the same context, so a schedule file needs no connection of its own. That is also why eve's client works only inside a tool call and inside `run`.

The provider lists the schedules of one creator with a query on the schedule ID. The ID starts with `teve-schedule:` and a hash of the agent, the definition, and the creator's scope, so the schedules of one creator share a prefix. The provider then describes each schedule of the page, because Temporal's list does not return the argument of a schedule's workflow.

### How a firing runs

The Temporal Schedule starts a workflow of the type `scheduleOccurrence` for each firing. Temporal names the workflow after the schedule and the time of the firing, and that workflow ID is the occurrence's `executionId`. The workflow reads the scheduled time from the search attribute `TemporalScheduledStartTime`, which Temporal sets, and runs one activity, `dispatchScheduleOccurrence`.

The activity runs the definition's `auth` and `run` in the worker. It is adapted from eve's `ScheduleDispatcher`. Temporal runs the activity again when it fails, up to ten attempts. A failure that no retry can fix, such as an `auth` that returns `null`, is a failure that Temporal does not retry. After the last attempt, the workflow runs a second activity for the `occurrence.failed` handler and then fails, so the Temporal UI shows the failed occurrence with its reason.

The workflow does not wait for the sessions that `run` starts. A session is a workflow of its own.

### How `run` starts a session

`to(channel, target).send(message)` calls the channel's `receive`, as `receive` on the channel handler does. The channel then calls `from(address).send(...)`, and teve sends the `sendMessage` update to a session, with Update-With-Start.

By default, teve changes two things for a scheduled send. The address becomes a hash of the schedule, the channel's address, and the key of the send, so the session is one that only this schedule reaches. The ID of the message is the key of the send, so a second attempt of the occurrence reaches the same session with the same message ID, and the session answers each ID once.

The message also says which schedule sent it. The session keeps that for the turn. While it is set, `ask_question` returns `unavailable` at once, and a connection call that needs a sign-in fails, because no person reads the question or the sign-in. The workflow also passes it to each tool call of the turn, and the schedule tools that change a schedule refuse the call. In eve, such a change needs a person's approval by default. teve has no approvals, and without this rule a schedule's own session could create schedules with no person involved.

With `session: "thread"`, teve changes neither thing. The address stays the channel's own, so the message reaches the session of the thread, and the message does not say that a schedule sent it. It is then a message of the conversation, with the `queue` policy, so it waits for a turn that runs. The ID of the message is still the key of the send, so a second attempt of the occurrence starts no second turn. eve has no such send. teve has it because a person who replies to a scheduled post writes to the thread's session, and that session has to know the post. A session from an earlier version of teve has no such message and replays as it ran.

### How an authored tool resumes after sign-in

The tool activity resolves a token for the caller captured at dispatch. If an interactive provider needs authorization, the activity returns a request with the tool revision and provider key. The session elects one call for the existing sign-in slot. That call re-enters the tool in a one-attempt activity until it reaches the provider. The provider starts the challenge and receives the connection callback URL.

The existing callback Update validates the attempt and nonce, then queues the callback. A one-attempt resume activity opens the same tool revision, verifies the caller and provider binding, and exchanges the callback. The token stays in memory for the rest of the invocation. The activity reports the exchange outcome even if later tool code fails. Calls waiting for the same sign-in probe the provider again after the winning call finishes.


### How a deferred tool runs

A definition with `tool: "deferred"` keeps its tools out of the agent's manifest. The manifest has the two catalog tools in their place, which an agent with a connection also has. eve's search, copied unchanged, takes a list of deferred tools next to the connections, so teve passes the schedule tools there. `teve__tool` then runs the tool by its name, in the `runConnectionTool` activity. That activity fills the same caller context as `runTool`, so a deferred tool reads the same caller.

### How a structured answer works

A message can carry an `outputSchema`. By default, the turn of such a message has one more tool, `eve__reply`, whose input schema is the message's schema. The tool is workflow code: it checks the input against the schema and returns. A stop condition ends the turn after a call that succeeds, as it does for `no_reply`, and the turn's outcome carries the input as `data`. A turn that ends with no such call fails. This is eve's design, with eve's tool name and description.

An agent with `structuredOutput: "provider"` gets the answer from the model's provider, and its turn has no reply tool. The workflow passes the schema to `streamText` as `output: Output.object({ schema: jsonSchema(outputSchema) })`. The AI SDK puts the schema into the options of each model call as `responseFormat`, and the provider turns `responseFormat` into its own request for a structured answer. For Anthropic that request is `output_config.format`. The model then needs no tool call for its answer, so a turn with no lookup is one short model call.

When the turn ends, the workflow reads the text of the last model call as JSON and checks it against the schema, with the code that checks the input of the reply tool. Text that is not JSON, or JSON that breaks the schema, fails the turn with the message of a missing reply. The workflow does not read the AI SDK's own `output` value. The check is workflow code, and a replay makes the same answer from the same history.

The setting reaches the workflow in the agent that `loadAgent` returns, so it is in the session's history. A turn of either kind starts the same activities in the same order: one model call for each step. A session from before this version therefore replays as it ran. Its agent has no `structuredOutput`, and its turns use the reply tool. `test/replay.test.ts` replays a history from the commit before, with five turns that have an `outputSchema`, and a history from this version.

The change adds no `patched()` marker. A marker would help in one case only: a worker of an earlier version that takes over a session of this version, as after a deploy that is rolled back. That worker replays the session with no error, which a replay on the commit before showed. Its code gives the turn a reply tool and finds no call of it in the recorded answer, so in its copy of the session the turn failed and the conversation has no answer for it. The sender already has the answer, and the model's next call does not. End such a session with `endSession` after a rollback, and start a new one.

#### What the order of the schema's keys costs

With `@ai-sdk/anthropic`, the order of the keys in the schema decides how fast Anthropic answers. On 2026-11-23, a script sent one request to `claude-sonnet-5-5` in five forms. The machine was quiet. Each round sent the five forms in a new random order, and the table has the median of ten rounds:

| What reached Anthropic | Median |
| --- | --- |
| `output_config.format`, a schema that the caller's own service sent every day, `type` before `description` | 0.92 s |
| The same schema, `description` before `type` | 2.28 s |
| A schema with one property renamed, `type` before `description` | 1.42 s |
| The same new schema, `description` before `type` | 2.34 s |
| The reply tool `eve__reply` | 2.72 s |

The key order is most of the difference, for a schema that Anthropic's API had seen often and for one that it had never seen. A new schema cost about half a second more than the familiar one in the fast order. `tool_choice` made no difference in an earlier comparison. The cause is not known.

The caller wrote `type` first. `@ai-sdk/anthropic` writes `description` first: its `sanitizeJsonSchema` builds each schema object again, with the keys in a fixed order. The AI SDK's `jsonSchema`, Temporal's payload converter, and teve's workflow keep the caller's order. A test reads the `responseFormat` that the provider's model receives in the worker and compares its JSON text with the caller's. Versions 4.0.105 and 4.0.107 of `@ai-sdk/anthropic` have no option that keeps the order.

So the worker puts the order back. `createTeveWorker` wraps the project's provider with the middleware in `src/request-body.ts`, as the middleware next to the provider's model. The function that orders the keys is in `src/schema-order.ts`. For a model call that has a schema and whose model is `@ai-sdk/anthropic`'s, the middleware runs the call on an object that inherits from the provider's model and has one more field in its config: `transformRequestBody`. The provider calls that function with the request body before it sends the body. The function writes the keys of `output_config.format.schema` in the order of the schema in `responseFormat`, which is the caller's. Every value stays the provider's, so `additionalProperties: false` and a description that the provider wrote are still there.

The middleware changes no object of the provider. A provider gives all its models one config object, and two model calls with two schemas can run in one worker at the same time, so each call gets its own object.

`transformRequestBody` is no part of the provider's public API. `@ai-sdk/anthropic/internal` declares it, and the Bedrock and Vertex providers of Anthropic models use it. If a later version stops calling it, the worker logs a warning once, the schema goes out in the provider's order, and `test/schema-order.test.ts` fails.

The tool list of a turn is fixed when the turn starts, so a message with an `outputSchema` cannot join a turn that runs. The same holds for a message with `history`, whose entries have to be turns of their own. Both start the next turn.

A `title` is the `staticSummary` of the session's workflow, which Temporal shows in its UI and its lists.

### How a schedule with a fixed cron runs

A schedule with a fixed cron is a Temporal Schedule too, but its files are the source and Temporal holds a copy. `syncSchedules` makes the copy match the files: it creates a Temporal Schedule, or updates the one that exists, and deletes one whose file is gone. `teve start` runs it once, after the worker is created. Two workers that start together both run it, and both end with the same Temporal Schedules.

Temporal fires a Temporal Schedule once, whatever the number of workers. eve's own runner for a server that is not Vercel fires in every process.

Each firing starts a workflow of the type `fixedSchedule`, which runs one activity with one attempt. For a schedule with a prompt, the activity starts a session with no channel and sends the prompt with Update-With-Start. The ID of the message is the workflow ID of the firing, so an activity that Temporal runs twice starts one turn. For a schedule with a handler, the activity calls `run`, and a `send` goes through the channel's `receive` to the session of the target.

`teve dev` does not run `syncSchedules`. A developer's machine that points at a shared Temporal server would otherwise replace that server's schedules with the ones of a working copy. The dev route runs the same code as the activity, in the process of `teve dev`.

### What is eve's and what is teve's

`scripts/vendor-eve.mjs` copies 28 files of eve for schedules, about 2,100 lines: `defineDynamicSchedules`, the client, the checks of a definition, the payload's envelope, the timing rules, named scopes, the in-memory provider, the shape of a schedule with a fixed cron, and the app's own identity. `src/schedules/shims/eve.ts` stands in for eve's session engine around them. `src/schedules/tools.ts` is eve's tools file without the tool approvals. The Temporal provider, the occurrence workflow, and the code that runs `run` are teve's.

## How a sandbox runs

A sandbox outlives every process that uses it, so nothing about it can live in a worker's memory. The session workflow keeps a small record instead. The record has three parts: what the provider needs to reach the sandbox again, such as a container name, the hash of each file that the model has read, and a mark that says the sandbox may be running.

A tool call of an agent with a sandbox runs in the `runSandboxTool` activity. The workflow sends the record with the call. When the tool asks for the sandbox, the activity resumes the sandbox that the record names, or starts one when the record names none. The activity returns the tool's output and what the call changed in the record, and it closes its connection. The next call can run on another worker, as long as that worker reaches the same Docker daemon or disk.

Four choices follow from Temporal's rules.

A session's sandbox takes its name from the workflow ID and the ID of the conversation's first run. A session that continues as a new run keeps its sandbox, because the first run's ID stays the same. A conversation that starts after `/new` or `endSession` gets a new sandbox, because that ID changes.

A failed command is a result, not a failed activity. `bash` reports `exit 1` to the model as an error, and the activity still completes. A failed activity returns nothing, so the workflow would lose the record of a sandbox that the call had just created.

A sandboxed call sends a heartbeat every four seconds. Temporal delivers a cancellation in the reply to a heartbeat, and a command can run for two minutes. Without heartbeats, a command would continue long after its session ended.

A session deletes its sandbox in its own workflow, in a block that cancellation cannot interrupt. For that block to run, `endSession` cancels the workflow. It used to terminate the workflow, and Temporal runs no workflow code after a termination. The session first waits for the command that is running to stop, then runs the `endSandbox` activity. `endSession` terminates the workflow only if those steps take more than 30 seconds.

### How an idle sandbox stops

A sandbox that runs costs money or memory, and a session can wait 30 days for its next message. eve stops a sandbox when its session is idle, and teve does the same with a timer in the workflow.

A tool call that opens the sandbox sets the mark in the record, with the `idleTimeoutMs` of the agent's sandbox environment. When a turn ends and the mark is set, the workflow waits that long for a message. If a message arrives, the next turn starts and the sandbox keeps running. If none arrives, the workflow runs the `stopIdleSandbox` activity and clears the mark. The activity calls the provider's `onSessionIdle()`, which stops the compute and never starts a sandbox to stop it.

The workflow waits for that activity before it reads the next message. A turn therefore never resumes a sandbox that is in the middle of a stop. The activity gives the provider two minutes and then returns, also when the provider fails. If the worker stops during the activity, Temporal ends the activity after three minutes, so a message never waits longer than that.

Only a tool call sets the mark, and a tool call from an earlier version of teve never set it. A session that started on an earlier version therefore replays without the timer and without the activity.

### Where the sandbox code comes from

The providers, the tools, and the sandbox API are eve's code. `scripts/vendor-eve.mjs` copies the shared files from an eve checkout to `src/vendor/eve/`, follows their imports, and rewrites the import paths. The script prints the count on each run. To add an entry while keeping the current copies of its dependencies, pass `--add <entry>`.

The importer applies `scripts/eve-subscription-search.patch` to eve's catalog so `teve__search` can discover channel events. If a newer eve changes that code, update the patch when refreshing the catalog.

Some of those files import parts of eve that teve does not have: eve's session context, its tool definitions, its package installer, its logger, and its channel contract. The script points those imports at the small replacements in `src/sandbox/shims/` and `src/channels/shims/`. `src/sandbox/runtime.ts` does the work of eve's session code. It builds templates, and it starts, resumes, stops, and ends a sandbox with the record from the workflow.

## The model activities

Two activities run a session's model calls. `invokeModelStreaming` runs a streamed call. `invokeModel` runs a call that does not stream, such as a compaction summary or a keep-warm request. Both are in `src/model-activity.ts`. The model object that the AI SDK calls inside the workflow is in `src/workflow-model.ts`.

Earlier versions of teve took both from version 1.24.0 of `@temporalio/ai-sdk`, Temporal's AI SDK plugin, and patched it. teve now has its own code, and it keeps the plugin's activity names, argument shapes, and result shape. A session that started on the plugin therefore replays on this version.

A project that installs teve patches no dependency. A project that upgrades from an earlier version removes the `@temporalio/ai-sdk` entry from `patchedDependencies` in its `pnpm-workspace.yaml` and deletes the patch file. pnpm otherwise stops the install with `The following patches were not used: @temporalio/ai-sdk@1.24.0`.

A session depends on three things that these activities do and the unpatched plugin's activities did not:

- **They give the provider's call a real abort signal.** The AI SDK puts an `abortSignal` into the options of a model call. The options reach the activity as JSON, and the signal arrives as `{}`. A provider's `fetch` refuses that object with `TypeError: RequestInit: Expected signal ("{}") to be an instance of AbortSignal`. Each activity passes its own cancellation signal in that place, so a cancelled turn also stops the provider's call.
- **The streaming activity keeps reasoning metadata.** Anthropic attaches a signature to each thinking block, and the provider needs that signature to send the block back on the next call. Without the signature, the provider drops the block and warns `unsupported reasoning metadata`. The signature arrives on a part in the middle of the block. The activity therefore collects the metadata of every part of a block, and the model object in the workflow gives it to the AI SDK with the block's last part.
- **The streaming activity sends a heartbeat every two seconds.** Temporal delivers a cancellation with the reply to a heartbeat. A heartbeat for each part of the answer alone would not see a cancel while the provider still reads the prompt.

The AI SDK needs Web APIs that the workflow sandbox lacks: `Headers`, `structuredClone`, and the stream classes such as `TransformStream`. `src/polyfills-workflow.ts` adds them. `createTeveWorker` makes that file the first module of the workflow bundle, because `ai` reads `TransformStream` as soon as the bundle loads it.

## Limits of this version

- **A compacted conversation has lost its older messages.** `getMessages` returns the summary and the recent messages. A page that shows a session's whole history must read it from the session's stream.
- **Compaction has run with a scripted model only.** The tests run real sessions in which a scripted model writes the summaries and reports the size of each prompt as its tokens. No run here has compacted a conversation with a real model, and no run has read a context window from the AI Gateway inside a worker.
- **A client cannot ask for a compaction.** eve has `compact()`. teve compacts only when a model call is over the threshold, and `POST /eve/v1/session/:sessionId/compact` returns 501.
- **Prompt caching has run against Anthropic's API once.** On 2026-11-23, a script ran real sessions on a local Temporal server, with a teve worker, `@ai-sdk/anthropic`, and `claude-sonnet-5-5`. The agents had instructions and a tool of about 18,800 tokens. A wrapper of `fetch` recorded each request body and the usage that Anthropic's API returned. In a session with the default cache, the second and third turns read 19,510 and 20,173 tokens from the cache, and the third read includes the first two turns. A fourth turn with a tool call read 20,836 and 20,894 tokens in its two model calls. In a session with `ttl: "1h"`, Anthropic reported every write as `ephemeral_1h_input_tokens` and none as `ephemeral_5m_input_tokens`, and the second and third turns read 19,510 and 20,167 tokens. The runs of the next entry read a 5-minute entry 7 minutes after its write and a 1-hour entry 70 minutes after its write, each after a keep-warm request in between. A 1-hour entry was also read 50 minutes after its write, with no request in between.
- **Keeping a cache warm has run against Anthropic's API on one day.** On 2026-11-23, a script ran real sessions on a local Temporal server, with a teve worker, `@ai-sdk/anthropic` 4.0.105, and `claude-sonnet-5-5`. Each agent had its own instructions, one tool, and `anthropic.effort` as `"low"`. A wrapper of `fetch` recorded each request body and the usage that Anthropic's API returned. Each session got one message, waited, and got a second message. `pmset -g log` showed that the machine did not sleep during the runs. The results for the 5-minute cache and for the prompt of 137,000 tokens are from a worker of this version. The results for the 1-hour cache and for `maxIdle` are from an earlier build of this change, which set a session's keep-warm record before a model call and not after it.
  - **The 5-minute cache, with the option.** The first turn made one model call, which wrote 16,791 tokens. The session sent its keep-warm request 240 seconds after that call. The request had `max_tokens: 0`, no `stream`, the message of that call, and its three breakpoints. Anthropic returned no content and `stop_reason: "max_tokens"`, with `cache_read_input_tokens: 16791`, `cache_creation_input_tokens: 0`, `input_tokens: 4`, and `output_tokens: 0`. The second message went out 7 minutes after the first. Its model call read 16,791 tokens and wrote 27.
  - **The 5-minute cache, without the option.** The second message, also after 7 minutes, read 0 tokens and wrote 16,418, which is the whole prompt.
  - **The 5-minute cache, with `structuredOutput: "provider"`.** The keep-warm request had `max_tokens: 1` and the turn's `output_config.format`. Anthropic returned the text `{`, with 16,575 tokens read, 0 written, and 1 output token. The second message after 7 minutes read 16,575 tokens and wrote 23.
  - **A prompt of 137,000 tokens.** The agent had `compaction: false`, an interval of one minute, and a first turn with a tool call. The keep-warm request had a body of 327 KB, the three messages of the turn's second model call, and four breakpoints. Anthropic answered in 0.8 seconds, with 136,963 tokens read and 0 written. A message 100 seconds after the first read 136,963 tokens and wrote 36.
  - **The 1-hour cache.** With `ttl: "1h"` and the option, the session sent its keep-warm request 50 minutes after its last model call. Anthropic reported 17,286 tokens read and 0 written. The second message went out 70 minutes after the first, and its first model call read 17,286 tokens and wrote 36. The same agent without the option read 0 tokens after 70 minutes and wrote 16,917 to the 1-hour cache.
  - **`interval: "1 minute"` and `maxIdle: "150 seconds"`.** The session sent a request 60 seconds and 120 seconds after its model call, each with 16,885 tokens read and 0 written. It then published `keep-warm.ended` with the reason `idle-limit`, and sent no request in the four minutes until its second message. In the same run, two sessions with the 5-minute cache sent a request every 4 minutes for an hour after their second turn. All 36 requests of that run to the 5-minute cache read their whole prompt and wrote nothing.
  - **The conversation.** In every session, `getMessages` returned the same messages before and after the wait, the stream's `events` topic had the same items, and the only new items were those of the `cache` topic.
- **Nothing has kept a prompt of several hundred thousand tokens warm, or kept one warm for a day.** The largest prompt of those runs had 137,000 tokens, and the longest wait was 70 minutes. No run has sent a second request to the 1-hour cache or reached a default `maxIdle`. With a real model, no session has continued as new while it waited, and no session had a memory slot, a compaction, a file in its conversation, or a channel. The tests cover a wait that continues as new, a clear, a miss, a failure, and a chat channel, with a scripted answer from a `fetch` in place of Anthropic's API.
- **What Anthropic takes in a keep-warm request comes from direct requests on one day.** On 2026-11-23, `claude-sonnet-5-5` refused `max_tokens: 0` for a request with `stream: true`, for a request with `output_config.format`, and for a request whose last message was the assistant's. A request without the format read nothing of an entry that a request with the format had written, and wrote 14,777 tokens of its own. A request whose tools had no `eager_input_streaming` read all 14,784 tokens of an entry that a streamed request with the field had written. Another model, or a later version of the API, can differ. A request that reads nothing ends the session's requests after one write of the prompt.
- **A keep-warm request goes to Anthropic's own API only.** The worker sends it for a model that `@ai-sdk/anthropic` calls there. A session on Bedrock, on Vertex, or on the AI Gateway sends none, because nothing has sent `max_tokens: 0` there. An agent whose provider options set a thinking budget gets a request that Anthropic refuses, so its session publishes `keep-warm.failed` and stops. On 2026-11-25, `claude-sonnet-4-5` and `claude-opus-4-5` refused `max_tokens: 0` and `max_tokens: 1` with `thinking.budget_tokens: 1024`: "`max_tokens` must be greater than `thinking.budget_tokens`". `claude-sonnet-5-5` takes no thinking budget, and it took `max_tokens: 0` with `thinking: { type: "adaptive" }`.
- **A session keeps its cache warm between turns only.** A turn that waits in a `sleep` or for an answer to a question sends no request, and its next model call can find the entry gone.
- **The session decides from its own clock whether an entry is still there.** It counts from the time at which it prepared its last model call, or sent its last keep-warm request. Anthropic counts from the time at which it got the request. The session's time is the earlier one, so a request goes out a little sooner than it has to.
- **A keep-warm request of an agent with a memory slot sends the conversation without what memory recalled.** The turn's own model calls had the recalled text before the turn's messages. The request therefore reads the cache up to the turn before, and writes the last turn once. The session's next turn starts from the same conversation. No run has measured this.
- **A worker of an earlier version cannot continue a session that has sent a keep-warm request.** The change has no `patched()` marker. A worker of the commit before failed the replay of each run that holds a request, with a nondeterminism error. After a rollback, end such a session and start a new one.
- **The AI Gateway's caching and Bedrock have run with a scripted model only.** The tests check the `providerOptions` and the breakpoints that a call of the Gateway or of Bedrock gets. No run had a Gateway key or Bedrock credentials. No run against a real model has combined caching with a compaction or with a memory slot.
- **A clear has run against Anthropic's API once.** In the same run on 2026-11-23, a session had two turns, the client cleared it, and a third turn followed. The request of the turn before the clear had three messages and 20,174 input tokens. The request of the turn after the clear had one message and 19,514 input tokens, as the session's first turn had, and it had no text of the earlier turns. The other clear tests use a scripted model: a clear at rest, a clear during a `sleep`, a clear while a question waits, a message that waits for a turn of its own, a cancel during a clear, a session on the Claude Code harness with the scripted Agent SDK, and two clears through eve's client. No test clears a session in a chat thread, and nothing has pressed a clear in a browser.
- **A dynamic function uses turn cadence by default.** With step cadence it sees the steering messages that the AI SDK took for that model call.
- **A memo lives in one worker's memory.** Another worker, or the same worker after a restart, runs the callback again.
- **Changes to teve's workflow can break open sessions.** `src/workflow.ts` is workflow code. A change to the order of its activities or timers fails the replay of sessions that are open. Guard such a change with Temporal's `patched()`, or end the open sessions first. `test/replay.test.ts` replays recorded histories of sessions, and it fails when the workflow no longer matches a history. The fixture list in `test/replay.test.ts` describes each history. Tool runtime histories cover the transition to heartbeats, output projection and provider search on both harnesses. Dynamic definition histories cover legacy turns, per-step catalogs and a memo carried across runs. When a release changes the workflow, save the history of a session from the release before it in `test/fixtures/histories/` and replay it in that test.
- **The Claude Code harness has run with an API key only.** On 2026-11-19 and 2026-11-20, a worker on macOS ran real sessions with the Agent SDK 0.3.328, Claude Code 2.1.328, and the models `claude-sonnet-5-5` and `claude-opus-5-5`: a tool call, a tool whose input is an object with any keys, a second turn that resumed the conversation, a `no_reply`, a cancel while the model wrote, a cancel while a tool ran, and a turn that resumed after Claude Code was killed while a tool ran. `teve dev` also ran the example agent. On 2026-11-22, four more sessions ran on `claude-sonnet-5-5` through the AI Gateway, with a Gateway token in `ANTHROPIC_AUTH_TOKEN`: a message that joined a turn after a tool call, a message that ended a `sleep`, a message that arrived while the model wrote its answer and started the next turn, and two messages that Claude Code held at `maxSteps` and answered together. No run has used a plan token from `claude setup-token`, a worker on Linux, or a deploy. A real model answered teve's request for a summary in runs of the Agent SDK alone, one of them for a conversation with a tool call. Inside a session, only a scripted SDK has run a summary of a long conversation, an `ask_question`, a `sleep`, a channel, and a session that continued as new.
- **A session on Claude Code carries Claude Code's transcript.** The transcript is part of what a session hands to its next run, with the conversation and the stream items of the last turn. A worker without External Storage must keep all of it under Temporal's limit of 2 MB for a payload. The session summarizes the conversation when the transcript reaches 1 MB, and it stays in its run while such a summary has failed. One turn whose tool results are larger than the limit still cannot be carried without External Storage. With External Storage the transcript can reach 8 MB. Each new run then reads its input from the store, and each turn's activity reads the whole transcript from the session before Claude Code starts, so a long transcript makes the start of a turn slower. The lines of one run are also in that run's history, and Temporal ends a run whose history passes 50 MB, so one turn that writes tens of megabytes of transcript still fails.
- **A message with an `outputSchema` fails on the Claude Code harness.** The reply tool that carries a structured answer belongs to teve's own loop, and so does `structuredOutput: "provider"`.
- **A structured answer from the provider has run against Anthropic's API on one day.** On 2026-11-23, a worker of this version ran real sessions on a local Temporal server, with `@ai-sdk/anthropic` 4.0.105 and `claude-sonnet-5-5`. A wrapper of `fetch` recorded each request body. Three things ran. First, one turn through `sendMessage` with an `outputSchema`, for an agent with `structuredOutput: "provider"` and `{ anthropic: { effort: "low" } }`. Its request had `output_config.format` of the type `json_schema`, a schema whose JSON text was the caller's, `output_config.effort` as `"low"`, and no tool, and `turn.end` had the answer as `data`. Second, the same message for an agent with the default setting. Its request had the tool `eve__reply`, `output_config.effort` as `"low"`, and no `output_config.format`. Third, 20 recorded decisions of a Slack agent's router, in one session of an agent with 20 lookup tools and a cached prompt of 61,000 to 77,000 tokens. Each decision was one model call with no reply tool. The schema in the first request was the JSON text that the router's own service sends, and all 20 answers named the decision that the router had made. A whole decision took 1.1 s at the median, 18 of the 20 took under 1.4 s, and the other two took 2.9 s and 3.0 s. teve added 0.09 s at the median. The same 20 decisions on a build that left the schema in the provider's order took 2.2 s at the median, 16 minutes earlier. No real model has called a tool and then answered through the provider, and no run has used a schema that Anthropic's structured output refuses, another provider, the AI Gateway, or a channel.
- **The caller's key order reaches Anthropic through `@ai-sdk/anthropic` only.** The worker restores the order with a hook that is no part of the provider's public API, for a model whose provider name has `anthropic`. A Bedrock or Vertex model of Anthropic's, and a model of the AI Gateway, get the schema as their provider writes it. Nothing has measured whether the order matters there.
- **A worker of an earlier version cannot continue a session that has an answer from the provider.** The change has no `patched()` marker. That worker replays the session with no error and counts the turn that had the answer as failed, so its conversation lacks the answer. After a rollback, end such a session and start a new one.
- **Provider options have run with one option.** The runs above set `anthropic.effort`. The tests check with a scripted model that the options reach the model calls of a turn and the summary of a compaction, and how they merge with the AI Gateway's caching. No run has set an option of another provider or of the Gateway.
- **Every turn in Claude Code holds a process.** A turn that waits for a `sleep` or for the answer to a question keeps its activity and its Claude Code process open. A worker has no limit of its own for these turns, and each one takes a slot that a tool's activity also needs. The activity of a turn runs for at most a day. A turn that waits longer starts its activity again and resumes, and after three attempts the turn fails.
- **A tool reads the sender that the session has when the call starts.** A message that joins a turn changes the sender when it arrives, before the model reads it. A tool call of the same step can then read the new sender, although the model made the call for the sender before. A call of a connection has the same rule.
- **The events of earlier turns start when the agent gets `eventHistoryBytes`.** A run that started before then carried the stream items of its last turn only, and the older events are gone.
- **A run that an earlier version continued does not know the session's initiator.** `ctx.session.auth.initiator` is `null` in that run and in the runs after it. A session that has not continued as new yet replays its first message and knows its initiator. A tool call that an earlier version started and that this version runs reads `0` as `turn.sequence`, `null` as the initiator, and the sender from the start of its turn.
- **A message does not stop a model call.** A message that arrives during a turn joins the turn at its next model call. The call that runs finishes first. A message that arrives while the model writes its final answer therefore starts the next turn.
- **A failed turn keeps its first message and drops the rest.** Tool results from before the failure are not added to the conversation, and neither is a message that joined the turn. The sender of that message receives the `turn.error`.
- **A file of a message stays on its platform.** teve keeps a reference and downloads the file for a model call. The worker keeps the last 16 files in memory. After a restart, or after 16 other files, the next model call of the session downloads the file again, and a file that is gone from the platform becomes a note for the model.
- **One worker version per task queue.** Two workers that serve the same task queue from different versions of the agent files give a session whichever version takes the activity.
- **A terminated session keeps its sandbox.** `temporal workflow terminate` and the Temporal UI's terminate button stop a session without its cleanup. Use `endSession`, or cancel the workflow.
- **A Docker or just-bash sandbox lives on one machine.** A session can use its sandbox only from a worker on the machine that created the sandbox. Use `VercelSandbox` when workers on several machines serve one task queue.
- **The Chat SDK channel has run only on a test adapter.** The tests and two manual runs with a real model used an adapter that records its calls and serves files from memory. In the second run, on 2026-11-18, the model described an image and read a PDF from one message. Nothing here has run `@chat-adapter/slack` or any other adapter against its platform.
- **One deploy to Vercel has run.** On 2026-11-18, `teve deploy` with Vercel CLI 66.2.0 deployed the example agent as a Daemon. The worker on Vercel served a session with a real model against a Temporal Cloud namespace that uses an API key, and it stopped cleanly when the Daemon scaled to zero instances. `teve start` and `teve chat --remote` also ran against a namespace that uses mTLS. No run has covered the AI Gateway on a Daemon, a sandbox on a Daemon, a deploy that replaces a worker in the middle of a turn, or an older Vercel CLI. The tests cover the files that `teve deploy` writes and the connection settings that `temporal` gives.
- **teve pins `ai` and the `@ai-sdk/*` providers to exact versions.** On 2026-12-05, a project that installed teve from a registry got `ai` 7.1.1 through the range `^7.0.173`, and its first turn failed with `AbortSignal is not defined`. The same project worked with `ai` 7.0.173. In 7.1, `ai` moved `mergeAbortSignals`, which calls `AbortSignal.timeout` and `AbortSignal.any`, into a shared module. Temporal's workflow sandbox has no `AbortSignal`, so the workflow most likely reaches that function. Before you raise a pin, run a real turn in a project that installs teve from a registry.
- **The browser chat has run in one browser.** Seven tests drive the session routes with eve's own client: a first message with a tool call, a second message, a read from every later line, a reconnect in the second turn, a question and its answer, a session that does not exist, and the end of a session. Manual runs on 2026-11-18 and 2026-11-19 used the page in a browser for messages, tool calls, and Markdown, and for a reconnect after the server restarted. Nothing has clicked a question's buttons in the page, and nothing has reconnected the page while a reply streamed.
- **The HTTP channel's auth has run with two policies.** Eight more tests in `test/eve-channel.test.ts` cover a file part, a file part with no media type, a session of another channel, the signed address of a caller, the default policy, a `channels/eve.ts` with `httpBasic`, a cancel through eve's client, and a second cancel of one turn. Three more cover a clear through eve's client at rest and during a turn, and the 501 of the compact route. The default policy accepts a caller on the machine of `teve dev`, refuses a request with the `Origin` of another site, and refuses every caller without the flag that `teve dev` sets. One manual run on 2026-11-19 called `teve dev` and `teve start` with `curl` and saw the same answers, and a `401` for a request with another `Host`. No test covers `jwtHmac`, `jwtEcdsa`, `oidc`, or `vercelOidc`. Those policies are eve's code, unchanged. No test has a caller on another machine. Nothing has served the channel behind a proxy or from a deployed worker.
- **No A2A client has called the A2A channel.** Seventeen tests in `test/a2a.test.ts` call it with JSON-RPC over `fetch`, against the built package: the Agent Card, a refused caller, a task and its reply, a file part, a second task and `ListTasks` with pages, a message sent twice, a caller that does not own a context, a question and its answer, a stream, a refused `SubscribeToTask`, reads that use no Update, a message that joins a task, `CancelTask` in three states of a task, a context that ended, and a request with no version. Two manual runs on 2026-11-19 sent messages with `curl` to `teve start` with a real model. A blocking `SendMessage` with no tool call completed within one request, and a `SendStreamingMessage` in the same context sent the working task, the reply, and the completed status. In the first run, a task whose tool could not reach its weather service came back as `TASK_STATE_WORKING` after `maxBlockingMs`, and a later read showed it completed. That run was before the reads that wait became Queries. No A2A SDK and no other agent framework has called the channel. Nothing has run it behind a proxy with `plainHttp: "forwarded-https"`, with `none()` as its policy, or with two messages for one context at the same moment.
- **A cancel has stopped one real model.** Tests in `test/cancel.test.ts` cancel a turn during `sleep`, during a model call that never ends, after a message joined the turn, before a model call read a message that joined it, while a question waits, and in a chat thread. One test in `test/sandbox.test.ts` cancels a command in a just-bash sandbox. Manual runs on 2026-11-19 used a real model. A cancel over the HTTP channel ended a turn 1.4 seconds after the request, and the next turn streamed only its own text. Ctrl+C in the terminal chat and the stop button of the chat page in a browser each stopped an answer that the model was writing, and the next message got its reply. Nothing has tested a cancel and an answer that arrive in one workflow task, or a sandbox provider other than just-bash.
- **A cancel waits for a model call whose worker died.** The call cannot confirm the cancel, so the turn stays open until the call's timeout of 10 minutes. `endSession` waits 30 seconds in that case and then terminates the session, which skips the delete of its sandbox.
- **A model call that a cancel stopped leaves a warning in the worker's log.** The provider's call fails with its own error when it is aborted, and the worker logs `Activity failed` for it. The session treats the turn as cancelled all the same.
- **A cancelled model call keeps none of its text.** The model's answer so far is in the stream and not in the conversation, so the model does not know what it had written.
- **An A2A request reads its whole context.** Each request asks the session for all of its events, two or three times, and builds eve's tables from them. A request that waits for a task does so again after each pause. A context with a long history answers more slowly, and nothing caches a read.
- **A race in A2A answers with `Internal error`.** An answer that arrives after the session withdrew its question, and a second answer to one question, get the JSON-RPC error `-32603` and no A2A error.
- **A reader of the stream polls.** A Query cannot wait for the next item, so after a quiet stretch a reader sees the next item up to a second late, and it describes the session up to ten times a second while it waits.
- **An answer has reached another session with a scripted model only.** Ten tests in `test/reply-to.test.ts` and one in `test/claude-code.test.ts` run real sessions on a local Temporal server. They cover an answer that starts the other session, a `no_reply`, a turn that failed, the texts and the context of `replyTo`, its sender and its schedule, a message with the `idle` policy during a question and during a `sleep`, such a message behind one with the `queue` policy, the refusals, and a turn in Claude Code. No run has sent an answer on Temporal Cloud or with a real model. No test covers a send that fails, a session that continues as new while a message with the `idle` policy waits, or two workers of different versions.
- **An answer waits as long as the other session's turn does.** A message with the `idle` policy has no time limit. A session whose turn waits a week for a person takes the answer after that week. A session that always has another message waiting never takes it.
- **An answer can start a session of an agent that is gone.** The send starts the other session when it does not run. When the worker no longer has that agent, the session's first turn fails at the load of the agent, and the answer is lost.
- **A session with `replyTo` messages stays open like any other.** It ends at its `sessionTimeout`. Nothing ends it when the session that it answers ends.
- **A schedule's `send` cannot name a session for its answer.** `to(channel, target).send()` takes eve's options and `session`. Only a message from `sendMessage` in `@nautilusengineering/teve/client`, or from the Update itself, has `replyTo` and the `idle` policy. A firing that should work apart from its thread sends that message from `run`.
- **A schedule has run on a local Temporal server only.** Twenty-one tests in `test/schedules.test.ts` run real sessions with a scripted model and the test adapter of the Chat SDK channel. They cover a create with its Temporal Schedule, the schedules of two senders, an `invoke`, a schedule that fires at the next minute, a question in a scheduled session, a refused change in a scheduled session, a firing that joins the session of its thread, a send with `history`, `title`, and `outputSchema`, deferred tools, a tool file that replaces the tools, a schedule with a fixed cron and its sync, the dev route, the client in `run` and in a tool, a disable, an update, a delete, a refused write, an `auth` that returns `null`, named scopes with the in-memory provider, and the files that do not load. One manual run on 2026-11-19 started `teve start` against a local server and saw the two Temporal Schedules of a project's schedule files. Nothing has run a schedule on Temporal Cloud, with a real model, with a real chat adapter, or under `teve dev`. No test waits for a schedule with a fixed cron to fire at its time. No test covers a `run` that fails and runs again, a one-time schedule whose time passes, a `delay`, or a structured answer from a real model.
- **Each firing leaves a session open.** A session that a schedule started for itself stays open until its `sessionTimeout`, 30 days by default, like any other session. A schedule that fires every minute starts 1,440 sessions a day. Set a shorter `sessionTimeout` for an agent with such a schedule, or send with `session: "thread"`.
- **A firing in a thread reads as a person's message.** With `session: "thread"`, the model reads the message as one that the schedule's creator wrote, and the turn can ask questions and change schedules. A schedule whose message tells the agent to create a schedule creates one on every firing.
- **A list of schedules can miss a new schedule.** The list comes from Temporal's visibility store, which Temporal updates after a write. A read by name does not have this delay.
- **A list describes each schedule of its page.** A page of 100 schedules is 100 calls to Temporal.
- **A missed firing runs late.** A firing that finds no worker waits on the task queue. After a long stop, the worker runs every firing that waited.
- **No connection has run against a real provider.** The tests use an MCP server and an identity provider that the tests start, with an `auth` definition of their own. One manual run on 2026-11-19 used `teve dev` with the same two stand-ins: the terminal chat printed the URL and the code, the page showed the card, and a browser that followed the URL came back through the callback route. Nothing here has run `connect()` from `@vercel/connect/eve`, a Vercel Connect project, or Linear's MCP server. Whether Vercel Connect accepts the development user of `teve dev` is unknown.
- **A sign-in on Vercel needs routes elsewhere.** A Daemon accepts no inbound traffic, so no provider can reach the callback route of a worker that `teve deploy` deployed.
- **Each connection call opens the server again.** A call connects to the MCP server, lists its tools, and closes. A server with many tools pays for the list on every call.
- **No test runs the Docker provider or the Vercel provider.** The tests run real sessions on just-bash and on a test provider that records its calls. One manual run on 2026-11-18 used `DefaultSandbox` with Docker: the container started, stopped after the idle time, resumed with its files, and was gone after `endSession`. The Vercel code is eve's and passes the type check, and nothing here has started a Vercel Sandbox with it.
- **Sandbox media reads use the worker's artifact store.** `read_file` returns an image or PDF to a supported model when the worker has an artifact store, and file metadata without one. [Tool media reference](reference.md#return-an-image-or-pdf-from-a-tool)
- **The AI Gateway path is tested only up to the gateway's key check.** The example and the tests set a provider. Without one, teve resolves each model ID with the AI SDK's `gateway` provider, and no run here had a gateway key.

## How teve loads subagents

The loader records a versioned target catalog on an agent with managed
subagents. Each target resolves to a private agent configuration on the worker.
An agent without a catalog follows the ordinary tool path. Child configurations
exclude tools that set `availableInSubagents: false`.

## How a delegated session reports to its parent

For a local specialist, the parent records each admission before an activity signals
the child on the same worker queue. The first call starts an independent
`agentSession`. Later calls signal that session and carry a sequence
number that lets the child ignore duplicate admissions across runs. Each call
starts its own deadline at admission. An expiring child tells the parent to
remove its binding.

A child sends a typed Signal when its turn ends. The parent accepts the
outcome only when its binding and call sequence match live work. The
parent takes results in settlement order before each model request. The turn
stays open while calls are pending or results remain queued. A cancellation removes the live binding
before the worker attempts to close the child. Continue-as-new keeps
idle bindings and sequence counters after admissions and cleanup drain.

A correction from the same requester enters the child's native steering queue.
The child reports which calls the model read, and the parent publishes
`outputOf` for those calls. An unread correction stays in the child inbox.

The child signals its parent when a question, sign-in, or approval opens.
The parent keeps its route in the pending interaction map and checks the
requester's identity before forwarding a response. The child checks the same
identity and applies its own response and tool policies. When the interaction
settles, the parent removes the route and publishes the interaction's outcome
before reporting that the answer was applied.
While a route stays open, the parent pauses the work budget for that child.
The parent and child run independent timers for the request's expiry.
The callback URL names the child session. The child checks the nonce before
accepting the provider callback.

A task snapshot reads a bounded page through the child's events Query.
A stream subscription opens only after the caller and the recorded parent
and child binding match. The Eve descendant reader also verifies the line of
the parent's `child.opened` event before following the child.
