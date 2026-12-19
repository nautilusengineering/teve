# Extensions

An extension shares tools, instructions, skills, hooks, connections, channels, schedules, and subagents across agents. Mount one in `agent/extensions/`. The filename supplies the prefix. Two mounts of the same package can use different configuration.

## Mount the built-in code and git extensions

teve vendors `eve`'s Apache-2.0 code and git extensions (from `eve@1.20.0`), so you do not need to install `eve` separately.

Keep your existing `agent/agent.ts` and instructions. Configure [a sandbox](reference.md#sandbox) with the repository in its workspace. For an agent using the default sandbox, set `defaultTools: true` in `defineAgent`. The sandbox supplies `bash`, `read_file`, `write_file`, and `edit_file`.

Mount the code extension in `agent/extensions/code.ts`.

```ts
import code from "@nautilusengineering/teve/extensions/code";

export default code({});
```

The agent gets coding instructions and the `code__investigate` and `code__review` skills. When a turn opens, teve runs the extension's project instructions with the session sandbox. eve's reader looks for `AGENTS.md`, then `CLAUDE.md`, and adds up to 64,000 bytes as a user message. teve remembers the message, or that neither file exists, until the conversation is cleared or the message is compacted away. A failed read leaves the turn usable, and teve reads again on the next turn.

teve differs from eve in two ways here:

- eve resolves project instructions with its other dynamic instructions. teve resolves them in the activity that opens the turn, because that activity opens the sandbox once and reports it to the workflow. Only the code extension's `instructions/project.ts` receives `ctx.getSandbox()`. Other dynamic instructions do not, and `ctx.messages()` is not available to project instructions.
- The copied reader runs `head -c 64001 < "$f"` where eve runs `head -c 64001 -- "$f"`, because the default sandbox's shell rejects `head --`.

To add GitHub instructions and the `git__pr` skill, mount the companion in `agent/extensions/git.ts`.

```ts
import git from "@nautilusengineering/teve/extensions/git";

export default git({});
```

These mounts do not clone a repository, install CLIs, or grant credentials. For GitHub operations, provide a process sandbox with the appropriate repository, CLI tools, and authorization. Import sandbox helpers from `@nautilusengineering/teve/extensions/code/sandbox` (for example `installCodeTooling`) and `@nautilusengineering/teve/extensions/git/sandbox`, and import the `gh` tool helper from `@nautilusengineering/teve/extensions/git/tools`. See [eve's sandbox preparation and GitHub setup](https://eve.dev/docs/code-extension), keeping `defineSandbox`, `VercelSandbox`, and `DockerSandbox` imported from `@nautilusengineering/teve/sandbox*` so they share teve's sandbox context.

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

In `shared/extension.ts`, declare a synchronous Standard Schema for mount settings (`defineExtension` is exported from both `@nautilusengineering/teve` and `@nautilusengineering/teve/extension`). This example uses Zod.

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

- Third-party `eve` extension packages built for npm can also be mounted directly (`eve/tools/approval` is routed to `@nautilusengineering/teve/tools/approval`, and `eve` dynamic definitions are normalized automatically). Mount the built-in code extension, not `eve/extensions/code` from the `eve` package. The package's reader keeps `head --`, so it reads no project instructions in the default sandbox.
