# Extensions

An extension shares tools, instructions, skills, hooks, connections, channels, schedules, and subagents across agents. Mount one in `agent/extensions/`. The filename supplies the prefix. Two mounts of the same package can use different configuration.

## Mount the eve code extension

Install `eve` in the agent project. The example uses the published `eve@1.20.0` package and its AI SDK peer. A project that only uses local teve extensions can omit both.

```sh
pnpm add eve@1.20.0 'ai@^7.1.4'
```

Keep your existing `agent/agent.ts` and instructions. Configure [a sandbox](reference.md#sandbox) with the repository in its workspace. For an agent using the default sandbox, set `defaultTools: true` in `defineAgent`. The sandbox supplies `bash`, `read_file`, `write_file`, and `edit_file`.

Mount the code extension in `agent/extensions/code.ts`.

```ts
import code from "eve/extensions/code";

export default code({});
```

The agent gets coding instructions and the `code__investigate` and `code__review` skills. When the turn opens, teve reads the sandbox workspace's `AGENTS.md`, falling back to `CLAUDE.md`. It adds up to 64,000 bytes as a user message. Once announced, the file stays in the conversation. Clear the conversation to read a changed file again. A missing file or failed read leaves the turn usable and can be retried on the next turn.

To add GitHub instructions and the `git__pr` skill, mount the companion in `agent/extensions/git.ts`.

```ts
import git from "eve/extensions/git";

export default git({});
```

These mounts do not clone a repository, install CLIs, or grant credentials. For GitHub operations, provide a process sandbox with the appropriate repository, CLI tools, and authorization. See [eve's sandbox preparation and GitHub setup](https://eve.dev/docs/code-extension). The local integration test exercises both mounts without credentials.

## Author a shared extension

An extension is a directory with an `extension.ts` declaration. Place contributions beside it using the same files as in [an agent](reference.md#agent-files).

```text
agent/
  agent.ts
  instructions.md
  extensions/
    support.ts
shared/
  extension.ts
  tools/
    label.ts
  skills/
    triage/
      SKILL.md
```

In `shared/extension.ts`, declare a synchronous Standard Schema for mount settings. This example uses Zod.

```ts
import { defineExtension } from "@nautilusengineering/teve";
import { z } from "zod";

export default defineExtension({
  config: z.object({ queue: z.string().default("inbox") }),
});
```

In `shared/tools/label.ts`, import the declaration to read this mount's validated settings.

```ts
import { defineTool } from "@nautilusengineering/teve";
import { z } from "zod";
import extension from "../extension.js";

export default defineTool({
  description: "Return the queue label for a ticket.",
  inputSchema: z.object({ ticket: z.string() }),
  execute({ ticket }) {
    return `${extension.config.queue}/${ticket}`;
  },
});
```

In `agent/extensions/support.ts`, import the declaration directly.

```ts
import shared from "../../shared/extension.js";

export default shared({ queue: "support" });
```

The agent can now call `support__label` and load `support__triage`. For a package without configuration, declare `export default defineExtension()` and mount it with `export { default } from "../../shared/extension.js"`.

## Loading and overrides

- A mount imports one declaration. A package can export its `extension.js` directly or declare the directory in `package.json` under `teve.extension` or `eve.extension`. The package entry point must resolve. teve looks for a declaration in `dist` first, then `source`. Include Markdown and skill assets in the published directory.
- Each mount has a separate module bundle. Its configuration stays on the worker. Dependencies imported as external packages can still share module state. Keep credentials out of descriptions, instructions, tool results, and errors.
- A mount named `support` also prefixes dynamic map keys, schedule IDs, and subagent names. A subagent's own files keep their local names. Channel routes keep their declared paths. Do not reuse a connection name or the reserved names `eve` and `teve` for a mount.
- To override one contribution, move `extensions/support.ts` to `extensions/support/extension.ts`, update relative imports, and add a matching file such as `extensions/support/tools/label.ts`. The agent's `tools/support__label.ts` takes highest priority. Default-export `disableTool()` from either override to remove the tool. Hooks and instructions are additive.
- The agent owns its model, memory, sandbox, and instrumentation. Extension roots cannot declare those or mount nested extensions. Normal restrictions on subagents, dynamic definitions, approvals, and tool names still apply.
- Install only trusted extensions. They execute as worker code. Mounted hooks can open the session sandbox during the opening event batch. Streaming hooks cannot. Dynamic instructions and tools use teve's own context and execution rules. Eve-specific workflow directives, extension state, and its extension build CLI are outside this interface.
- Edits inside the agent directory trigger a development reload. Restart the worker for changes to a separate package or shared directory. Deploy updated workers before adding mounts to running agents.

## Test with the published package

The sandbox test uses a small local package by default. To run it against the published package, set `TEVE_TEST_EVE_DIR` to the absolute path of an installed `eve` package with its dependencies and run `pnpm vitest run test/extension-sandbox.test.ts`. The test uses local Temporal, a mock model, and just-bash.
