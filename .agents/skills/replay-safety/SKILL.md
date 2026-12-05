---
name: replay-safety
description: Temporal workflow determinism, replay compatibility, Continue-As-New safety, and replay fixture checklist for changes touching src/workflow.ts or any workflow-bundled module.
---

# Temporal replay & workflow safety checklist

Use this skill whenever editing `src/workflow.ts`, any module imported transitively by `src/workflow.ts`, or adding a new Temporal workflow exported from `src/workflow.ts`.

## 1. Sandbox determinism

- Zero `node:*` imports (`node:crypto`, `node:fs`, `node:buffer`, etc.) anywhere reachable from workflow code. Put pure workflow-safe helpers in a dedicated module with a top-of-file comment noting sandbox safety, and verify with `pnpm guard:invariants`.
- Use Temporal workflow primitives only (`wf.uuid4()`, `wf.condition()`, `wf.sleep()`, `Date.now()` from workflow time). Perform all I/O, hashing with `node:crypto`, and external RPCs in activities.

## 2. Backward-compatible replay

Open sessions continue running on newly deployed workers, replaying their recorded event history against the new workflow code.

- **Never** add, remove, reorder, or conditionally change commands (activities, timers, child workflows, signals, Continue-As-New boundaries) along paths taken by existing histories without guarding via `wf.patched("<descriptive-id>")`.
- Adding a brand-new Update/Signal handler (`wf.setHandler`) does not emit commands on old histories that never receive that message, **provided** nothing in the main loop, `carry()`, `canContinueAsNew()`, or `finally` emits commands when the new feature's state is empty.
- Run the entire replay fixture suite:
  ```sh
  pnpm vitest run test/replay.test.ts
  ```
  Never delete or rewrite existing fixture histories in `test/fixtures/` to make a replay pass.

## 3. Continue-As-New & handler drain

- Rotate proactively before Temporal history/Update limits (`wf.workflowInfo().continueAsNewSuggested` or explicit Update count threshold).
- Wait for `wf.allHandlersFinished()` (or `stream.continueAsNew(...)` in `agentSession`) so Updates admitted during drain are captured in the carried state rather than dropped.
- Bound carried queues, active registries, and dedup receipts by **both count and UTF-8 bytes**.
- Expire dedup receipts and tombstones by explicit deadline timestamp — never evict unexpired retry receipts by count.

## 4. Lineage, retries, and rollout

- Fence deliveries into existing sessions with `firstExecutionRunId` so a closed-and-recreated workflow ID cannot receive stale events.
- Derive deterministic `operationId` and fixed `deadlineAt` before invoking retryable side-effect activities so retries never duplicate work or re-run non-idempotent hooks.
- Call out rollout order in the PR description whenever adding a new workflow type or Update (workers must deploy before callers invoke the new type).
