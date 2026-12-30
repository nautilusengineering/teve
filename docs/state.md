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

An activity gets a snapshot and sees its own changes. On settlement, teve applies the writes together if every slot the activity read still has the same version. Independent slots can commit concurrently. If a parallel tool changed a slot that another writer read, the later result reports a state conflict. The conflicting write is discarded. The tool may already have performed external work, so teve does not rerun it to resolve the conflict.

An activity retry starts from its original snapshot. Only the final result contributes writes, including valid writes reported with a terminal tool error. A cancelled or timed-out attempt whose state never reached the session loses its pending writes. A previously accepted result remains durable. Streaming turn hooks and outbound channel events use a segment snapshot and commit at segment completion. Opening hooks and inbound channel deliveries commit before the next stage starts.

Workflow tool bodies may use state outside `ctx.step()`. The body starts from the same snapshot on each journal replay and submits writes only when the tool settles. Both handle methods throw inside `ctx.step()`. Return the step result from the tool and save it from a `call.settled` hook.

State is stored in Temporal history. Store application data and omit secrets or credentials.
