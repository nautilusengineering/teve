---
name: teve-repo
description: Contributor workflow for working inside the teve repository: local Temporal testing, scoped vitest commands, vendored Eve sync, and dist build verification.
---

# Working in the teve repository

Use this skill when developing inside a `teve` checkout. Do **not** use the consumer skill (`skills/teve/SKILL.md`) for repo development.

## Prerequisites

- Node.js `>= 24` and `pnpm`.
- Temporal CLI (`temporal`) on `PATH` for integration tests using `TestWorkflowEnvironment.createLocal()`.

## Fast local loop

1. After editing TypeScript files, run:
   ```sh
   pnpm typecheck
   pnpm guard:invariants
   ```
2. Run only the test file(s) covering your change (use `-t` to filter further):
   ```sh
   pnpm vitest run test/<suite>.test.ts -t "<pattern>"
   ```
3. If you touched `src/workflow.ts` or any module imported by a workflow, always run the replay suite:
   ```sh
   pnpm vitest run test/replay.test.ts
   ```
4. Before committing changes to `src/` or `ui/`, rebuild tracked build artifacts and verify package exports:
   ```sh
   pnpm build
   pnpm typecheck
   pnpm guard:invariants
   git diff --check
   ```

## Vendored upstream code

- `src/vendor/eve/` is copied from `vercel/eve` via `scripts/vendor-eve.mjs`. Do not hand-edit copied files; keep `teve`-specific adaptations in `src/sandbox/shims/`, `src/channels/shims/`, `src/connections/shims/`, and `src/schedules/shims/`.
- The copied files come from two eve commits. Each file's header names its commit. The extension files (`public/extension`, `extensions/code`, and `extensions/git`) come from `eve@1.20.0`, and the other files come from an older commit. To regenerate only the extension files, run `node scripts/vendor-eve.mjs <eve@1.20.0 checkout> --extensions`. A run without `--extensions` moves every file to the checkout's commit.
- The script also edits copied text where teve cannot run eve's code as written. `EXTENSION_EDITS` in `scripts/vendor-eve.mjs` lists each edit, and the script fails when eve no longer contains the text.
- `src/vendor/durable-harness/` carries its Apache-2.0 license notice; preserve all `LICENSE` and `NOTICE` files when running `pnpm build`.

## Running examples locally

```sh
pnpm example              # builds and runs examples/weather via `teve dev`
pnpm example:claude-code  # builds and runs examples/claude-code via `teve dev`
```

Copy `.env.example` to `.env.local` if you need live model credentials. Never commit any `.env*` file other than `.env.example`.
