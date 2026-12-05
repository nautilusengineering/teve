# Contributing to teve

Thank you for contributing to `teve`. If you use a coding agent, see [AGENTS.md](AGENTS.md) and `.agents/skills/` for contributor conventions and invariants.

## Prerequisites

- **Node.js** 24 or later
- **pnpm** 12 (`pnpm install` applies `patches/@temporalio__ai-sdk@1.24.0.patch`)
- **Temporal CLI** (`temporal` on `PATH` for integration tests that start a local dev server)

## Setup & local verification

```bash
pnpm install
pnpm typecheck
pnpm build
pnpm guard:invariants
```

Run targeted Vitest suites while iterating:

```bash
pnpm vitest run test/replay.test.ts
pnpm vitest run test/<suite>.test.ts
```

Run the full test suite before opening a PR:

```bash
pnpm test
```

## Key rules

1. **Temporal replay safety.** Any change to `src/workflow.ts` or other `*-workflow.ts` files must preserve determinism for in-flight histories. Run `pnpm vitest run test/replay.test.ts` on every workflow edit, and gate new history-altering commands behind `patched(...)` when existing sessions could be running. Add a recorded history fixture when introducing a new workflow command shape.
2. **Workflow sandbox purity.** Workflow modules must never import Node built-ins (`node:*`, `fs`, `crypto`, etc.) or call ambient I/O APIs (`fetch()`, filesystem access, external network RPCs). Put side effects in activities. `pnpm guard:invariants` checks static imports automatically.
3. **Vendored code.** Do not hand-edit files in `src/vendor/eve/`. Update upstream copies via `node scripts/vendor-eve.mjs <path-to-eve-checkout>`, or put `teve`-specific integration code in `src/` and shims in `src/*/shims/`.
4. **Built artifacts (`dist/`).** While `teve` supports direct GitHub installs, `dist/` is tracked in git. Run `pnpm build` after changing `src/` or `ui/` and commit the updated `dist/` files alongside your source changes. CI checks that `dist/` stays in sync.
5. **Documentation.** Keep new documentation pages concise (`<= 20,000` bytes) and write `teve` in lowercase. Update `docs/reference.md` or `docs/how-it-works.md` when changing public APIs, CLI behavior, or worker requirements.

## Pull requests

- Keep PRs focused and small where possible.
- Ensure `pnpm typecheck`, `pnpm build`, `pnpm guard:invariants`, `pnpm vitest run test/replay.test.ts`, and affected tests pass before requesting review.

### Write the PR description

A reviewer should understand the change in under a minute. `.github/pull_request_template.md` gives every PR the same three sections.

1. **Why the change.** Write exactly one sentence. Name the problem and what becomes possible after the PR ships.
2. **Special things to note.** Write one to three bullets that a reviewer must know before they read the diff. Always list a new `wf.patched(...)` marker, a new replay fixture, a change to vendored eve code, and any rollout order, such as deploying workers before the callers of a new workflow. Write `- None.` if there are none.
3. **Change outline.** Show the shape of the change. Do not write a changelog that lists every file. Use only the views that explain this PR, in the order that is easiest to follow:
   - a `diff` block of the `package.json` exports, a type, or an endpoint contract
   - a shallow file tree with a comment on each changed responsibility
   - pseudocode or a call tree for changed behavior

Use a `diff` block when the PR changes a shape that already exists. Show the whole block when most of the shape is new.

````markdown
## Why the change

An eve agent that imports `eve/events` fails to load in teve, so this PR adds the `teve/events` export.

## Special things to note

- `teve/events` is eve's module, copied by `scripts/vendor-eve.mjs`. Review the script change, not the copied files.

## Change outline

One new subpath export.

```diff
 "exports": {
   "./channels": { ... },
+  "./events": {
+    "types": "./dist/vendor/eve/public/events/index.d.ts",
+    "default": "./dist/vendor/eve/public/events/index.js"
+  },
```
````

If you use a coding agent, ask it to run the `visual-pr` skill in `.agents/skills/visual-pr/`. The skill reads the diff, writes the description in this format, and updates the PR with `gh pr edit`.

## License

By contributing to `teve`, you agree that your contributions will be licensed under the Apache License, Version 2.0 (see [LICENSE](LICENSE)).
