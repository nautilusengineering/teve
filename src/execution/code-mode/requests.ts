import { z } from "zod";
import { PROGRAM_LIMITS } from "./limits.js";
import type { ProgramHostAction } from "./types.js";

const nonBlank = z.string().refine((value) => value.trim().length > 0);
const file = z.strictObject({
  url: z.url({ protocol: /^https$/ }).refine((value) => {
    const parsed = new URL(value);
    return !parsed.username && !parsed.password;
  }, "File URLs must not contain credentials."),
  mediaType: nonBlank,
  filename: nonBlank.optional(),
});
const agent = z.strictObject({
  target: nonBlank,
  input: z.strictObject({
    message: z.string(),
    model: nonBlank.optional(),
    reasoning: nonBlank.optional(),
    outputSchema: z.record(z.string(), z.json()).optional(),
    files: z.array(file).optional(),
  }),
});
const ask = z.strictObject({
  request: z.strictObject({
    prompt: nonBlank,
    title: z.string().optional(),
    display: z.enum(["confirmation", "select", "text"]).optional(),
    allowFreeform: z.boolean().optional(),
    initialOptionId: z.string().optional(),
    options: z.array(z.strictObject({
      id: nonBlank,
      label: nonBlank,
      description: z.string().optional(),
      style: z.enum(["danger", "default", "primary"]).optional(),
    })).optional(),
  }).refine(
    (request) => request.display !== "select" || request.initialOptionId === undefined ||
      request.options?.some(({ id }) => id === request.initialOptionId),
    'The initialOptionId must match an option id.',
  ),
});

const tool = z.strictObject({ target: nonBlank, input: z.json() });

const sleep = z.strictObject({ seconds: z.number().positive().max(PROGRAM_LIMITS.elapsedMs / 1000) });

export function parseHostAction(kind: ProgramHostAction["kind"], input: unknown): ProgramHostAction {
  switch (kind) {
    case "agent": return { kind, ...agent.parse(input) };
    case "tool": return { kind, ...tool.parse(input) };
    case "ask": return { kind, ...ask.parse(input) };
    case "sleep": return { kind, ...sleep.parse(input) };
  }
}
