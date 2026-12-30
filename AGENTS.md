# AGENTS.md

Guidance for coding agents (and humans) working in this repository. For setup and contribution policy, see [CONTRIBUTING.md](./CONTRIBUTING.md).

## About teve

teve is a filesystem-first framework for durable AI agents built on Temporal and the Vercel AI SDK. You author an agent as a directory on disk — `agent.ts`, `instructions.md`, `tools/`, `skills/`, `channels/`, `connections/`, `schedules/`, `sandbox.ts`, `memory.ts`, and `subagents/` — and teve runs every conversation as a durable Temporal workflow. See [README.md](./README.md) and [docs/reference.md](./docs/reference.md).

Always style the framework name as `teve`, lowercase, in user-facing copy, docs, prompts, comments, and headings.

## Skills

- **Working inside this checkout:** use the contributor skills in [`.agents/skills/`](./.agents/skills/):
  - [`teve-repo`](./.agents/skills/teve-repo/SKILL.md) — local Temporal setup, scoped test commands, vendoring, and build artifacts.
  - [`temporal-developer`](./.agents/skills/temporal-developer/SKILL.md) covers Temporal workflows, activities, workers, and SDK integrations. Begin with its [TypeScript guide](./.agents/skills/temporal-developer/references/typescript/typescript.md) for teve. [Upstream revision](https://github.com/temporalio/skill-temporal-developer/tree/db4cbca5e5d278b99631d522ad7f93c14f20ec8f)
  - [`replay-safety`](./.agents/skills/replay-safety/SKILL.md) — Temporal determinism, `wf.patched()`, Continue-As-New, and replay fixture checks before touching workflow code.
  - [`pr-simplify`](./.agents/skills/pr-simplify/SKILL.md) — fresh-eyes line-reduction and invariant pass when asked to simplify a branch or PR.
  - [`release`](./.agents/skills/release/SKILL.md) — bump `package.json` and open a release PR against `main` so CI publishes to npm and creates the GitHub release.
  - [`visual-pr`](./.agents/skills/visual-pr/SKILL.md) — writes or updates a PR description in the format that [CONTRIBUTING.md](./CONTRIBUTING.md) describes, when asked for by name.
  - Codex discovers `.agents/skills/` automatically. For Claude Code, run this from the repository root to link any missing skills into the gitignored `.claude/skills/` directory.

    ```sh
    mkdir -p .claude/skills
    for skill in .agents/skills/*; do
      link=".claude/skills/${skill##*/}"
      if [ ! -e "$link" ] && [ ! -L "$link" ]; then
        ln -s "../../$skill" "$link"
      fi
    done
    ```
- **Building applications *with* `teve`:** consumers install [`skills/teve/SKILL.md`](./skills/teve/SKILL.md). Do not follow the consumer skill's install commands while developing inside this repository.

## Find the right code

- `src/workflow.ts` — `agentSession` (and auxiliary workflows); highest-risk file for Temporal replay compatibility.
- `src/activities.ts` — Temporal activities (agent loading, tool execution, connections, channels, schedules, memory, Claude Code bridge).
- `src/worker.ts` — `createTeveWorker`, Temporal worker assembly, and AI SDK middleware pipeline.
- `src/client.ts` & `src/http-client.ts` — typed session clients (direct Temporal and HTTP).
- `src/loader.ts` & `src/define.ts` — agent directory loader, manifest compilation, and authoring helpers.
- `src/channels/` — channel authoring contract, HTTP host/server, Eve HTTP channel, Chat SDK delivery, and session operations.
- `src/connections/` — MCP connections, OAuth sign-in callbacks, and catalog search (`teve__search` / `teve__tool`).
- `src/schedules/` — Temporal Schedule provider and dynamic/fixed schedule runtime.
- `src/sandbox/` — sandbox providers (including Boat computer-use adapter) and shims.
- `src/claude-code/` — Claude Agent SDK harness integration, transcript carry, and credential routing.
- `src/execution/` — managed subagent tasks and sandboxed code mode (`workflow()`).
- `src/approval/` — tool approval policy evaluation and interaction state.
- `src/vendor/eve/` & `src/vendor/durable-harness/` — vendored Apache-2.0 upstream code (**do not edit by hand**).
- `ui/` — browser chat UI served by `teve dev` (compiled into `dist/ui/`).
- `test/replay.test.ts` & `test/fixtures/` — recorded Temporal histories replayed against the current workflow bundle.
- `src/model-activity.ts` & `src/workflow-model.ts` — the `invokeModel` and `invokeModelStreaming` activities, and the workflow-side model that calls them. Open sessions replay against the activity names and shapes.
- `src/polyfills-workflow.ts` — Web APIs that the AI SDK needs in the workflow sandbox; first module of the workflow bundle.

## Commands

Run from the repository root:

```sh
pnpm typecheck                  # TypeScript check across src/ and test/
pnpm build                      # Compile dist/ and ui/ (must stay in sync when dist/ is tracked)
pnpm guard:invariants           # Mechanical checks: workflow sandbox, exports, doc budgets, hygiene
pnpm lint:comments              # No-comments ratchet: fail on comments in ui/ or new comments in changed files
pnpm vitest run <file> -t <re>  # Run one targeted test file or test name locally
pnpm vitest run test/replay.test.ts  # Replay every recorded Temporal session history
pnpm test                       # Full build + full 50+ file suite (heavy; reserve for CI or core changes)
```

Prefer fast local iteration: run `pnpm typecheck`, `pnpm guard:invariants`, `pnpm lint:comments`, and the narrowest relevant `vitest run <file>` while iterating. Always run `pnpm vitest run test/replay.test.ts` after any edit to `src/workflow.ts` or any workflow-bundled module. Leave the full `pnpm test` sweep to CI unless changing shared session/workflow plumbing or explicitly requested. For docs-only changes, run `pnpm guard:invariants` and `git diff --check`.

## Regenerate derived and vendored files

Never hand-edit generated or vendored artifacts to silence a failure. Update the source, regenerate, and include the output:

| Changed source | Required action |
| --- | --- |
| Any file under `src/` or `ui/` | Run `pnpm build` and commit updated `dist/` artifacts (required while consumers install via GitHub URL). |
| `src/workflow.ts` or any workflow-bundled file | Run `pnpm vitest run test/replay.test.ts`. Guard command-order changes with `wf.patched(...)`, and record a new replay fixture when shipping a release that changes workflow commands. |
| Vendored Eve files (`src/vendor/eve/`) | Run `node scripts/vendor-eve.mjs <path-to-eve-checkout>`, keep `LICENSE`/`NOTICE`, and fix any `pnpm typecheck` diagnostics in shims. Check out the eve commit that the file headers name. The extension files (`public/extension`, `extensions/code`, and `extensions/git`) name a newer commit than the other files. To regenerate only the extension files, pass `--extensions`. A run without `--extensions` moves every file to the checkout's commit. |
| Public exports in `package.json` | Run `pnpm build && pnpm guard:invariants` to confirm every `.js` and `.d.ts` entry resolves. |
| Public docs under `docs/` | Keep every new Markdown page at or below **20,000 bytes** (~5,000 tokens) so coding agents can read it in a single tool call. Run `pnpm guard:invariants`. |

## Temporal workflow invariants

1. **Strict workflow sandbox purity.** `src/workflow.ts` and every module it imports transitively must be deterministic and free of `node:*` built-ins, ambient network/filesystem I/O, or unseeded randomness. `pnpm guard:invariants` checks workflow import graphs mechanically.
2. **Preserve replay compatibility.** Open sessions continue on newly deployed workers. Never remove, reorder, or conditionally skip commands (activities, timers, child workflows, markers, signals) on existing histories without `wf.patched("<id>")`. Registering a new Update/Signal handler that never fires on old histories is safe, but verify with `test/replay.test.ts`.
3. **Bound history, queues, and Continue-As-New state.** Every long-lived workflow must bound both item count and byte size for queues, receipts, and carried state; rotate proactively before Temporal history/Update limits; wait for `wf.allHandlersFinished()` (and stream drain) before `continueAsNew`; and expire dedup receipts by deadline rather than evicting live retry windows by count.
4. **Pin session lineage and make retries idempotent.** Cross-workflow deliveries into an existing session must fence `firstExecutionRunId` so a closed-and-recreated session ID never receives stale work. Activity retries must reuse stable operation IDs and deadlines without re-executing non-idempotent authorization side effects.

## Coding, API, and security principles

1. **Keep the core lean and obvious.** Express invariants as types, assertions that fail loudly with actionable error messages, or rules in `scripts/guard-invariants.mjs`. Error messages are agent documentation: state what failed and how to fix it.
   Do not write code comments. `pnpm lint:comments` fails on any comment in `ui/` and on any changed or new file elsewhere that gains a comment relative to `origin/main` (vendored files under `src/vendor/` and compiled `dist/` are excluded). Tool directives (such as `@ts-expect-error`, `biome-ignore`, `eslint-`, `v8 ignore`, `@__PURE__`, `@deprecated`, triple-slash references, and JS JSDoc type tags) are allowed. Record non-obvious decisions in `docs/` instead of inline comments.
2. **Wrap third-party types.** Do not leak third-party library internals into `teve`'s public TypeScript exports.
3. **Derive names from file paths.** Tools, skills, channels, connections, and subagents take their identifiers from their filenames on disk; do not add redundant `name` fields to definitions.
4. **Non-interactive CLI by default.** CLI commands (`teve dev`, `teve start`, `teve deploy`, `teve chat`) must never require interactive prompts when flags or environment variables supply the answer.
5. **Security baseline:**
   - Authorize every access on the server using the verified caller tuple (`authenticator`, `principalType`, `principalId`, `issuer`, `subject`, and tenant `attributes`); never trust client-supplied IDs or roles.
   - Bind anonymous callers to the originating workflow lineage (`sessionId` + `firstExecutionRunId`).
   - Enforce streaming byte limits on HTTP/webhook ingress *before* buffering or signature verification, returning `413` on oversized bodies (including chunked requests).
   - Treat external event and webhook payloads as untrusted data, never trusted instructions.
   - Keep secrets, tokens, and internal details out of client-facing errors, workflow history where avoidable, and logs. Never commit `.env` files (use `.env.example` for documentation).

## Git and PR conventions

- Keep PR descriptions short and reviewer-oriented. Follow "Write the PR description" in [CONTRIBUTING.md](./CONTRIBUTING.md): one sentence on why, one to three notes for the reviewer (including rollout and compatibility, such as deploying workers before enabling new workflow callers), then an outline of the change with the public API first.
- Do not modify `scripts/doc-size-baseline.json` upward — baselines may only shrink.
- If `pnpm guard:invariants` fails, fix the violation rather than bypassing the check.
