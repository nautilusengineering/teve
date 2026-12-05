---
name: pr-simplify
description: Fresh-eyes simplification pass for a branch or PR in teve: cut accidental complexity, unify duplicate logic, tighten invariants, and remove low-value tests without weakening safety guarantees.
---

# PR simplification pass

Run this skill only when asked to simplify a branch or PR (or during an explicit review/cleanup pass).

## Procedure

1. Read `git diff origin/main...HEAD` end-to-end with fresh eyes.
2. Look for high-leverage cuts:
   - **Bolted-on complexity:** replace ad-hoc patches or multi-branch state machines with one cleaner data representation or invariant.
   - **Duplicate machinery:** unify repeated helpers (canonicalization, auth checks, byte budgeting, error translation) instead of copying logic across files.
   - **Dead code & unused parameters:** remove orphan options, unreachable fallbacks, and unused exports.
   - **Workflow safety:** never simplify away `wf.patched(...)` guards, `firstExecutionRunId` checks, streaming byte caps, or receipt/tombstone bounds.
   - **Tests:** keep tests that assert real behavioral invariants and failure interleavings; remove duplicate assertions that only re-test trivial helpers.
3. Re-run verification after edits:
   ```sh
   pnpm typecheck
   pnpm guard:invariants
   pnpm vitest run test/replay.test.ts
   pnpm vitest run <affected-tests>
   pnpm build
   ```
4. Summarize net LOC removed, simplified invariants, and verification results.
