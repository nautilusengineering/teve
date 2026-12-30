# teve

teve runs AI agents as Temporal workflows. You write an agent as a folder of files, the way you do in [eve](https://eve.dev). teve runs each conversation as one Temporal workflow and calls models through the [AI SDK](https://ai-sdk.dev). It does not use the Workflow SDK.

The path of each file says what the file is:

```text
agent/
├── agent.ts              # the model and its limits
├── instructions.md       # the system prompt
├── tools/
│   └── get_weather.ts    # a tool named get_weather
├── skills/
│   └── packing.md        # a skill named packing
└── sandbox.ts            # where the agent runs commands and edits files
```

## Create an agent

You need Node 24 or later.

1. Create a project with a starter agent.

	```bash
	npx @nautilusengineering/teve@latest init my-agent
	```

	`teve init` writes the project files and installs teve and Zod with npm. To use pnpm, run `pnpm dlx @nautilusengineering/teve@latest init my-agent`.

2. Put your AI Gateway key in `my-agent/.env.local`.

	```bash
	AI_GATEWAY_API_KEY=...
	```

3. Start the agent.

	```bash
	cd my-agent
	npx teve dev
	```

The starter agent is in `agent/`. `agent.ts` sets the model, `instructions.md` holds the system prompt, and `tools/get_weather.ts` is a tool named `get_weather` that returns made-up weather. The file name is the tool name that the model sees.

To add teve to a project that you already have, install the package from npm, then write `agent/agent.ts` and `agent/instructions.md` yourself:

```bash
npm install @nautilusengineering/teve zod
```

Or run `npx @nautilusengineering/teve@latest init .` in the project. `teve init` writes only the files that the project lacks, and it writes the starter agent only when the project has no `agent/` or `agents/` directory. It installs with the package manager of the project's lockfile.

A model ID such as `anthropic/claude-opus-5.5` goes to the AI Gateway, which reads `AI_GATEWAY_API_KEY`. To call a provider directly, set `provider` in `teve.config.ts`. The [reference](docs/reference.md#project-config) shows how.

## Run the example from this repo

You need Node 24 or later, pnpm, and an Anthropic API key. teve starts its own local Temporal server.

1. Clone the repo and install the packages.

	```bash
	git clone git@github.com:nautilusengineering/teve.git
	cd teve
	pnpm install
	```

2. Set your key.

	```bash
	export ANTHROPIC_API_KEY=sk-ant-...
	```

3. Start the example agent.

	```bash
	pnpm example
	```

	teve builds, starts a Temporal dev server on `localhost:7233`, and opens a chat with the agent in `examples/weather/agent/`. It also prints `Chat in your browser: http://127.0.0.1:3000`. That page is a second way into the same agent.

4. Ask a question.

	```text
	› What should I pack for a trip to Oslo?
	⚙ load_skill {"name":"packing"}
	  ↳ 1. Call `get_weather` for the destination. 2. Below 10°C, list a coat, gloves and a hat. …
	⚙ get_weather {"city":"Oslo"}
	  ↳ {"city":"Oslo, Norway","temperatureC":0.1,"windKmh":8.6}
	It's 0.1°C in Oslo with light wind (8.6 km/h), so pack:
	- A warm coat
	- Gloves
	- A hat
	```

5. With the chat open, edit `examples/weather/agent/instructions.md` and save. teve prints `↻ reloaded agent/instructions.md`. Your next message uses the new instructions, in the same conversation.

6. Type `/exit`, then run `pnpm example` again. The conversation continues where it stopped, because the dev server keeps its data in `examples/weather/.teve/temporal.db`. Open `http://localhost:8233` to see the session as a workflow in the Temporal UI.

## Give the agent a sandbox

A sandbox is a shell and a file system that belong to one session. An agent with a sandbox gets the tools `bash`, `read_file`, `write_file`, and `edit_file`. A one-line file in `tools/` adds `glob`, `grep`, `web_fetch`, `sleep`, `no_reply`, or `ask_question`. The [reference](docs/reference.md#tools-from-eve) shows the file.

1. Write `agent/sandbox.ts`.

	```ts
	import { DefaultSandbox, defineSandbox } from "@nautilusengineering/teve/sandbox";

	export const environment = DefaultSandbox.environment();

	export default defineSandbox(() => environment.open());
	```

2. Run `npx teve dev` and ask the agent to run a command.

`DefaultSandbox` uses Docker when a Docker daemon runs on the machine. Under `teve dev` with no Docker daemon, it uses just-bash, a shell inside the teve process with no isolation. The [reference](docs/reference.md#sandbox) lists the other providers.

teve stops a Docker or Vercel sandbox when its session has had no message for 5 minutes, and resumes it on the next use. The files stay, and the processes end. The [reference](docs/reference.md#idle-stop) shows how to change that time.

Call `getSandboxState(client, { agent, session })` from `@nautilusengineering/teve/client` to read a session's recorded sandbox identity and idle-stop state without opening the sandbox. The call returns `null` until the session records a sandbox. See the [client API](docs/reference.md#client-api).

## Run an agent on Claude Code

An agent can run its turns in Claude Code, on a Claude plan or on an API key. The agent keeps its instructions, tools, skills, and sandbox.

1. Install the Agent SDK at the version that teve names.

	```bash
	npm install @anthropic-ai/claude-agent-sdk@0.3.328
	```

2. Set `harness` in `agent/agent.ts`.

	```ts
	import { defineAgent } from "@nautilusengineering/teve";

	export default defineAgent({ model: "claude-opus-5-5", harness: "claude-code" });
	```

3. Set the credential. `claude setup-token` prints a token for your Claude plan.

	```bash
	export CLAUDE_CODE_OAUTH_TOKEN=sk-ant-oat01-...
	```

4. Run `npx teve dev`.

In this repo, `pnpm example:claude-code` runs such an agent. The [reference](docs/reference.md#claude-code-harness) says what Claude Code gets from the agent, what differs from teve's own loop, and what Anthropic's terms allow a plan token for.

## Next.js

[Serve the chat API from a Next.js route](docs/next.md) with `@nautilusengineering/teve/next`. The route uses your existing Temporal client. The worker can run anywhere it can poll Temporal.

## Deploy to Vercel

`teve deploy` runs the worker on Vercel as a [Daemon](https://vercel.com/docs/daemons), a container that Vercel keeps running. You need a Temporal Cloud namespace that takes API keys, and a [Vercel CLI](https://vercel.com/docs/cli) that knows Daemons. Version 66.2.0 works.

1. Name the namespace in `teve.config.ts`.

	```ts
	import { defineConfig } from "@nautilusengineering/teve";

	export default defineConfig({ temporal: "my-agents.a1b2c" });
	```

2. Link the directory to a Vercel project, and give the project the two keys that the worker reads.

	```bash
	vercel link
	vercel env add TEMPORAL_API_KEY production
	vercel env add AI_GATEWAY_API_KEY production
	```

3. Deploy.

	```bash
	npx teve deploy
	```

	The first run writes `Dockerfile.teve`, `.dockerignore`, and a `daemons` entry in `vercel.json`. Commit the three files.

4. Put `TEMPORAL_API_KEY` in `.env.local`, and chat with the deployed agent.

	```bash
	npx teve chat --remote
	```

`teve dev` ignores `temporal` and stays on the local server. The [reference](docs/reference.md#deploy) lists what `teve deploy` writes and how it differs from `eve deploy`. One deploy to Vercel has run with this command. [How teve works](docs/how-it-works.md#limits-of-this-version) says what that deploy covered.

## Read more

- [Session state](docs/state.md) covers durable values shared by tools and session callbacks.
- [Extensions](docs/extensions.md) shows how to mount eve’s code and git extensions or share your own tools and skills across agents.
- [Reference](docs/reference.md): agent files, tool options, the sandbox, commands, environment variables, and the client and worker APIs.
- [How teve works](docs/how-it-works.md): what a session is in Temporal, why an edit applies without a restart, how a sandbox runs, and the limits of this version.
- [Contributing](CONTRIBUTING.md), [Agent guide](AGENTS.md), and [Security policy](SECURITY.md).

## Change teve

The repo commits its build output in `dist/`, so that an install from GitHub needs no build step. `pnpm test` builds and then runs the tests. Commit `dist/` with the source change that produced it.

The code in `src/claude-code/` is adapted from [durable-harness](https://github.com/vercel-labs/durable-harness), which has the Apache 2.0 license. Its license text is in `src/vendor/durable-harness/LICENSE`.

The sandbox code in `src/vendor/eve/` is a copy of files from [eve](https://github.com/vercel/eve), which has the Apache 2.0 license. Do not edit those files. To take a newer eve, run `node scripts/vendor-eve.mjs <path to an eve checkout>`, then fix what `pnpm typecheck` reports. [How teve works](docs/how-it-works.md#where-the-sandbox-code-comes-from) says what the script does.

When you change `src/workflow.ts`, `test/replay.test.ts` tells you whether sessions that are open can continue. [How teve works](docs/how-it-works.md#limits-of-this-version) says how to add a history to that test.

## What this version has

Channels can watch external events through `experimental.subscriptions` with `catalog`, `onSubscribe`, and `onEvent`. Emit from a channel route with `args.experimental.subscriptions.emit` or from a host with `ChannelHandler.emit`. Use `createGitHubCiChannel` for signed GitHub CI webhooks. [Durable event subscriptions](docs/reference.md#durable-event-subscriptions)

In a root session, the agent finds events with `teve__search` and `subscriptions__<source>__`, starts watches with `teve__subscribe`, and stops them with `teve__subscription_stop`. This release requires a finite TTL and defers MCP `experimental.events`. Roll workers with `subscriptionRoute` before enabling subscription routes.

Version 0.1 has agent folders, tools, tool approval policies, subagents and tasks, code mode, memory, skills, a sandbox, durable sessions, live reload, a terminal chat, a browser chat in `teve dev`, questions for the person, a cancel for the turn that runs, eve's HTTP channel with route authentication, an A2A channel for other agents, a Chat SDK channel for platforms such as Slack, connections to MCP servers with a sign-in for the person, compaction of long conversations, a clear of a conversation that keeps the session, prompt caching for Anthropic models with a 1-hour option and an option that keeps the cache of an idle session warm, definitions that a function builds for each session, schedules with a fixed cron, schedules that the agent creates while it runs, a harness that runs an agent's turns in Claude Code, and a deploy command for Vercel. A message can carry images and PDFs, and a message that arrives during a turn joins the turn. The [reference](docs/reference.md#channels) shows how to add each channel, and how to [add a connection](docs/reference.md#connections). The reference also shows how to [tune compaction](docs/reference.md#compaction), how to [serve many tenants from one agent](docs/reference.md#dynamic-definitions), how to [run the agent on a schedule](docs/reference.md#schedules), and how to [let the agent create schedules](docs/reference.md#dynamic-schedules). eve's channels for one platform, OpenAPI connections, and evals are not built.

## Prior art

teve builds directly on three projects and references:

- **[eve](https://github.com/vercel/eve)** ([docs](https://eve.dev/docs)) — Vercel's filesystem-first framework for durable AI agents (Apache 2.0). teve adopts eve's agent directory layout and authoring surface (`agent.ts`, `instructions.md`, `tools/`, `skills/`, `channels/`, `connections/`, `schedules/`, `hooks/`, `sandbox.ts`, `memory.ts`, and `subagents/`) and vendors parts of eve's sandbox, channel, prompt-caching, and runtime modules in `src/vendor/eve/`, running sessions on Temporal instead of the Workflow SDK.
- **[durable-harness](https://github.com/vercel-labs/durable-harness)** ([docs](https://vercel.com/docs/agent-harnesses)) — Vercel Labs' durable runtime for coding-agent harnesses (Apache 2.0). teve's Claude Code harness in `src/claude-code/` adapts durable-harness's transcript-backed session loop, tool-less host MCP bridge, and crash recovery onto a Temporal session workflow and activity.
- **[Temporal documentation](https://docs.temporal.io/)** — Temporal's [TypeScript SDK docs](https://docs.temporal.io/develop/typescript), the [Vercel AI SDK integration guide](https://docs.temporal.io/develop/typescript/integrations/ai-sdk) and [`@temporalio/ai-sdk`](https://github.com/temporalio/sdk-typescript/tree/main/contrib/ai-sdk) (from which teve adapted its model activities and workflow sandbox polyfills while keeping wire compatibility), and Temporal's [`skill-temporal-developer`](https://github.com/temporalio/skill-temporal-developer) reference for replay-safe workflows, Update and Signal handling, Continue-As-New, and time-skipping tests.

## License

Licensed under the [Apache License, Version 2.0](LICENSE). See [NOTICE](NOTICE) for third-party attributions.
