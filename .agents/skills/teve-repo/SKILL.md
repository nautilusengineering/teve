---
name: teve-repo
description: Contributor workflow for working inside the teve repository: local Temporal testing, scoped vitest commands, vendored Eve sync, and dist build verification.
---

# Working in the teve repository

Use this skill when developing inside a `teve` checkout. Do **not** use the consumer skill (`skills/teve/SKILL.md`) for repo development.

## Prerequisites

- Node.js `>= 24` and `pnpm`.
- Temporal CLI (`temporal`) on `PATH` for integration tests using `TestWorkflowEnvironment.createLocal()`.
- Never edit `node_modules/@temporalio/ai-sdk` manually — `pnpm install` applies `patches/@temporalio__ai-sdk@1.24.0.patch` automatically via `pnpm-workspace.yaml`.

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
- `src/vendor/durable-harness/` carries its Apache-2.0 license notice; preserve all `LICENSE` and `NOTICE` files when running `pnpm build`.

## Running examples locally

```sh
pnpm example              # builds and runs examples/weather via `teve dev`
pnpm example:claude-code  # builds and runs examples/claude-code via `teve dev`
```

Copy `.env.example` to `.env.local` if you need live model credentials. Never commit any `.env*` file other than `.env.example`.
