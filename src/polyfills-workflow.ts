// Workflow-sandbox safe. `workflowBundlerOptions` evaluates this module before every other module of the
// workflow bundle. It adds the Web APIs that the AI SDK needs and the sandbox lacks. Node has them all, so
// outside the sandbox it changes nothing.
// Adapted from `src/load-polyfills.ts` of `@temporalio/ai-sdk` 1.24.0 (MIT, see NOTICE).
// @ts-expect-error The package ships no types.
import structuredClone from "@ungap/structured-clone";
import { Headers } from "headers-polyfill";
import * as streams from "web-streams-polyfill";

const scope = globalThis as Record<string, unknown>;
for (const [name, value] of Object.entries({ ...streams, Headers, structuredClone })) {
  if (name !== "default" && !(name in scope)) scope[name] = value;
}
