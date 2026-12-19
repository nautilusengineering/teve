# Hooks

A hook runs your code after a session records an event on its stream, such as a session starting, a tool finishing, token usage being recorded, or a turn ending. Place hooks in `agent/hooks/*.ts` (or nested directories such as `agent/hooks/auth/load-profile.ts`) and import `defineHook` from `@nautilusengineering/teve/hooks`.

## Define a hook

```ts
// agent/hooks/persist.ts
import { defineHook } from "@nautilusengineering/teve/hooks";
import { reply, usage } from "@nautilusengineering/teve/events";

export default defineHook({
  events: {
    async "*"(event, ctx) {
      await db.query(
        `insert into agent_events (session_id, line, index, type, data)
         values ($1, $2, $3, $4, $5)
         on conflict (session_id, line, index) do nothing`,
        [ctx.session.id, ctx.position.line, ctx.position.index, event.type, event.data],
      );
    },
    async "turn.settled"(event, ctx) {
      const totals = usage(ctx.view).total;
      const parts = reply(ctx.view, event.data.turnId);
      await saveTurnSummary({
        sessionId: ctx.session.id,
        turnId: event.data.turnId,
        outcome: event.data.outcome,
        reply: parts.map((part) => part.value),
        usage: totals,
        idempotencyKey: ctx.occurrence.idempotencyKey,
      });
    },
  },
});
```

- The hook's slug is its path under `hooks/` without the extension (`agent/hooks/audit.ts` is `"audit"`, `agent/hooks/auth/load-profile.ts` is `"auth/load-profile"`).
- Files matching `*.test.*` or `*.spec.*` are ignored.
- `*` matches every committed fact, after typed handlers for that event, in sorted slug order.
- Progress events (`content.delta`, `call.input`, `call.progress`) reach only handlers keyed on their exact type, never `*`.

## Context and controls

Every handler receives `HookContext`:

- `ctx.view`: immutable `SessionView` snapshot as of the commit line. Query it with selectors from `@nautilusengineering/teve/events` (`reply`, `usage`, `calls`, `parts`, `turns`, `activeTurn`, `failure`).
- `ctx.position`: `{ line, index }`, monotonic across the session and stable across retries.
- `ctx.occurrence`: `{ idempotencyKey, abortSignal }`. Pass `idempotencyKey` to external services.
- `ctx.memo(key, fn)`: caches plain-JSON lookups scoped to the hook and event key.
- `ctx.cancel(reason?)`: stops the running turn before its next model call; the turn settles `cancelled`.
- `ctx.end(reason?)`: retires the session ahead of queued follow-up messages and drops pending continuations; emits `session.ended` with `cause: { hook }`.
- `ctx.emitData(kind, value, options?)`: records a durable app-defined `data.emitted` fact once the handler succeeds, inheriting the triggering event's scope. Pass `{ id }` to replace an earlier item with the same `kind`, `id`, and turn scope in place, or `{ scope: "session" | "turn" }` to override the default scope. No-op on `session.ended`. Values must be plain JSON; each item is limited to 16 KiB, and each hook run is limited to 64 items and 128 KiB total.
- `ctx.continue(message, options?)`: available only on `turn.settled` and `*` handlers. Starts the next turn after a completed turn (or a turn this hook cancelled), yielding if a person sends a message, cancels, clears, or ends the session first.

Calling `ctx.cancel()`, `ctx.end()`, `ctx.emitData()`, `ctx.continue()`, or `ctx.memo()` after the handler resolves throws.

## Errors and subagent isolation

- An unhandled error thrown during a turn fails the turn and discards any `ctx.cancel()`, `ctx.end()`, `ctx.emitData()`, or `ctx.continue()` queued by that handler. Hook errors are not retried automatically; catch optional errors yourself.
- Errors thrown between turns (such as `context.settled` or `session.ended`) are logged without failing the session.
- A subagent can define its own `hooks/` directory. Its hooks run only for that subagent's turns; parent hooks do not run for subagents.

## Differences from eve

- `teve` runs turn hooks in a session-scoped Temporal activity checkpointed via heartbeats, so hooks still receive `turn.settled` with `outcome: "cancelled"` when the turn is stopped.
- Opening hooks (`session.started`, `delivery.admitted`, `turn.started`, `delivery.consumed`, or `*`) finish before the first model call so `ctx.cancel()` and `ctx.end()` prevent any model call.
- `ctx.emitData()` updates `ctx.view` immediately after the handler finishes, and `teve` publishes the `data.emitted` facts to the session stream when the hook activity returns (after opening or clear hooks, or after `turn.settled` for turn hooks). Emitted `data.emitted` facts do not re-trigger hooks.
- [Extension hooks](extensions.md) can call `ctx.getSandbox()` during the opening event batch when the agent has a sandbox. Other hook calls have no sandbox access.
