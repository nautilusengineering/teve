# Session state

Declare a handle once at module scope and share it wherever a session needs the same named slot.

```ts
import { defineState } from "@nautilusengineering/teve/context";

export const budget = defineState("my-agent.budget", () => ({ used: 0, limit: 25 }));

export function recordUsage() {
  budget.update((current) => ({ ...current, used: current.used + 1 }));
  return budget.get();
}
```

Call `get()` or `update(fn)` from a session tool, hook, channel delivery or event handler, or dynamic callback. Set `dynamicDefinitions` on agents that use state from a `defineDynamic` callback so teve can restore the callback’s original snapshot. The first access initializes the slot. Use synchronous, plain JSON values and small state. A session can carry up to 64 slots and 64 KiB of serialized state. Names beginning with `teve.` or `teve:mount.` are reserved. State survives turns, worker restarts, Continue-As-New, and `/clear`. Each new subagent starts with empty state.

An activity reads a snapshot and sees its own staged changes. Write updater functions that depend only on their argument. When concurrent activities write the same slot, teve re-runs only the stale slot's updaters in their original order against the current value. Both tools keep their original execution and outputs. A slot accessed only through `get()` never blocks writes to another slot. Prefer `update(fn)` to mutating an object returned by `get()`, since teve can only replay changes made through the updater.

An activity sends a commit to its session only when it writes state. Reads and lazy initialization use the ordinary activity result. A successful commit survives retries and cancellation, even if the tool result is lost. Cancellation before commit discards the pending writes. A retry may still re-execute the tool under its existing retry policy, so give any external side effects an idempotency key. The workflow keeps a receipt until the activity settles or its scope is cancelled. Receipts track the latest checkpoint for each active activity. Continue-As-New carries the committed state, and workflow reset reconstructs state from the retained history.

Opening hooks, inbound channel deliveries and dynamic callbacks commit when they finish. Streaming hooks and outbound channel handlers commit at stream checkpoints, at most once every five seconds while the model streams text, and finish any remaining writes at segment completion. A changed activity checkpoint adds one Update exchange in the uncontended case. A commit can rebase up to 24 times before reporting contention. The session size limit also applies after rebasing.

Workflow tool bodies may use state outside `ctx.step()`. The body starts from the same snapshot on each journal replay and submits writes only when the tool settles. Both handle methods throw inside `ctx.step()`. Return the step result from the tool and save it from a `call.settled` hook.

State is stored in Temporal history. Store application data and omit secrets or credentials.
