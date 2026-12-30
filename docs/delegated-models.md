# Model selection for delegated tasks

To let the model select a copy's model, export `agent({ models })` from
`agent/tools/agent.ts`. A string entry is a description keyed by model ID.
An alias can specify `{ model, description, reasoning, modelContextWindowTokens, modelOptions }`.
The model sees the configured keys and descriptions. An omitted model uses
the root model configuration, which resolves again in the child when dynamic. To offer a different list for each caller, resolve the
tool with `defineDynamic` and enable `dynamicDefinitions: "turn"` or
`"step"` in the agent config.

```ts
import { defineDynamic } from "@nautilusengineering/teve/tools";
import { agent } from "@nautilusengineering/teve/tools/agent";

export default defineDynamic(ctx => {
  const tenant = ctx.session.auth.current?.attributes?.tenant;
  return agent({
    models: tenant === "research"
      ? { detailed: { model: "openai/gpt-5.4", description: "Long analyses", reasoning: "high" } }
      : { "openai/gpt-5.4-mini": "Short lookups" },
  });
});
```

Pass `models: "*"` to accept a tool-capable AI Gateway model ID or name
and an optional `reasoning` effort. The advertised efforts are `none`,
`minimal`, `low`, `medium`, `high`, and `xhigh`. The Gateway catalog
must support the requested effort for an explicit model. An explicit model
defaults to provider reasoning. A reasoning-only call overrides the effort
of the model selected by the root configuration in the child. Export `agent({ models: (selection, ctx) => ... })` directly to wrap
an approved Gateway selection inside the child. Return a model ID or a
[dynamic model selection](reference.md#dynamic-definitions).

A task keeps its explicit model selection and effort override. A continuation
can omit those fields or repeat their original values, including a key that has
since left the current caller's list. A conflicting value closes an idle
task. Code Mode applies the same validation to `ctx.agent("agent", input)`
before starting a child.
