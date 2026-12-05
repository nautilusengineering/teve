// Copied from vercel/eve@53cecd7e58f1, packages/eve/src/tools/provided/sleep.ts.
// Copyright 2026 Vercel, Inc. Apache-2.0; see src/vendor/eve/LICENSE. teve changed the import paths.
import { defineWorkflowTool, type WorkflowExecuteToolDefinition } from "../../../../sandbox/shims/tools.js";
import {
  INTERRUPTED_OUTPUT_SCHEMA,
  toInterruptibleModelOutput,
  type InterruptedOutput,
} from "./interrupted.js";
import { executeSleepTool } from "../../../../sandbox/shims/tools.js";
import { defineJsonSchema } from "../../../../sandbox/shims/tools.js";

const MAX_SLEEP_SECONDS = Math.floor(Number.MAX_SAFE_INTEGER / 1_000);

const SLEEP_TOOL_DESCRIPTION =
  "Wait for a specified amount of time before continuing. Use this when a process or condition needs time to change before it is useful to check its progress or status again.";

/** Input to the `sleep` tool: how many seconds to wait. */
export interface SleepToolInput {
  seconds: number;
}

/**
 * Result of the `sleep` tool: the seconds waited, or an interruption when a new message ended the
 * wait early.
 */
export type SleepToolOutput = { waitedSeconds: number } | InterruptedOutput;

export const SLEEP_INPUT_SCHEMA = defineJsonSchema<SleepToolInput>({
  type: "object",
  properties: {
    seconds: {
      type: "number",
      exclusiveMinimum: 0,
      maximum: MAX_SLEEP_SECONDS,
      description: "How long to wait, in seconds.",
    },
  },
  required: ["seconds"],
  additionalProperties: false,
});

const SLEEP_OUTPUT_SCHEMA = defineJsonSchema<SleepToolOutput>({
  oneOf: [
    {
      type: "object",
      properties: { waitedSeconds: { type: "number", exclusiveMinimum: 0 } },
      required: ["waitedSeconds"],
      additionalProperties: false,
    },
    INTERRUPTED_OUTPUT_SCHEMA,
  ],
});

/**
 * Defines the opt-in durable `sleep` tool.
 *
 * Export it from `agent/tools/sleep.ts`:
 *
 * ```ts
 * import { sleep } from "eve/tools/sleep";
 *
 * export default sleep;
 * ```
 *
 * Each call runs as a durable workflow, so the wait does not hold an
 * application runtime open. A new message ends the wait early.
 */
export const sleep: WorkflowExecuteToolDefinition<SleepToolInput, SleepToolOutput> = frameworkTool(
  defineWorkflowTool({
    description: SLEEP_TOOL_DESCRIPTION,
    execute: interactionOnly(executeSleepTool),
    inputSchema: SLEEP_INPUT_SCHEMA,
    outputSchema: SLEEP_OUTPUT_SCHEMA,
    toModelOutput: toInterruptibleModelOutput,
  }),
);
import { frameworkTool, interactionOnly } from "../../../../sandbox/shims/tools.js";
