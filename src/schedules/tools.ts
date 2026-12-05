// Adapted from context/schedule-collection-tools.ts in vercel/eve@08034cde67d2.
// Copyright 2026 Vercel, Inc., Apache-2.0; see src/vendor/eve/LICENSE.
import { z } from "zod";
import type { ToolDefinition } from "../define.js";
import { loadContext, ScheduleIdKey } from "../sandbox/shims/context.js";
import { bindScheduleCollection, schedules } from "../vendor/eve/public/experimental/schedules/client.js";
import type { DefinedDynamicSchedules, DynamicSchedulesDefinition } from "../vendor/eve/public/schedules/subscription.js";
import { MAX_SCHEDULE_DELAY_MINUTES } from "../vendor/eve/runtime/schedules/validation.js";
import { scheduleCollectionToolPrefix } from "../vendor/eve/shared/schedule-collection-tools.js";

const nameSchema = z
  .string()
  .min(1)
  .max(256)
  .regex(/^[0-9A-Za-z][0-9A-Za-z._-]*$/)
  .describe("Readable display label; it may repeat. Creation returns a unique management name.");
const managementName = z
  .string()
  .min(1)
  .max(256)
  .describe("Exact unique management name returned by create/get/list, not the display label.");
const timezoneSchema = z.string().describe("IANA timezone; omission means UTC. Delays need no timezone.");
const expressionSchema = z.discriminatedUnion("type", [
  z
    .object({
      type: z.literal("cron"),
      cron: z.string().describe("Five-field cron: minute hour day-of-month month day-of-week."),
      timezone: timezoneSchema.optional(),
      jitter: z.number().int().min(1).max(15).optional(),
    })
    .strict(),
  z
    .object({
      type: z.literal("single"),
      at: z.string().describe("Local YYYY-MM-DDTHH:mm, without offset or fractions."),
      timezone: timezoneSchema.optional(),
    })
    .strict(),
  z
    .object({
      type: z.literal("delay"),
      minutes: z.number().int().min(1).max(MAX_SCHEDULE_DELAY_MINUTES),
    })
    .strict(),
]);
const timingGuidance =
  "For relative requests use expression { type: 'delay', minutes: 1 }; the delay starts when the call runs and rounds up to minute precision (up to 59 seconds later). Do not guess the clock or ask for a timezone for delays.";

function requirePerson(): void {
  if (loadContext().get(ScheduleIdKey) === undefined) return;
  throw new Error(
    "A schedule started this session, and no person is present, so this session cannot change schedules. Say what should change, for the schedule's creator to do."
  );
}

export interface ScheduleToolsMember {
  readonly definition: DynamicSchedulesDefinition<any, any, any>;
  readonly collection: string;
  readonly scope?: string;
  readonly description?: string;
}

type Tools = Record<string, ToolDefinition>;

export function scheduleCollectionTools(definition: DynamicSchedulesDefinition<any, any, any>, collection: string): Tools {
  return scheduleTools([{ definition, collection }], scheduleCollectionToolPrefix(collection));
}

export function scheduleScopesTools(
  scopes: readonly (ScheduleToolsMember & { readonly scope: string })[],
  slug: string
): Tools {
  if (scopes.length === 0) throw new Error(`Schedule tools "${slug}" have no scopes.`);
  return scheduleTools(scopes, slug);
}

function scheduleTools(members: readonly ScheduleToolsMember[], slug: string): Tools {
  const first = members[0] as ScheduleToolsMember;
  const named = first.scope !== undefined;
  const memberOf = (input: unknown): ScheduleToolsMember => {
    if (!named) return first;
    const scope = (input as { readonly scope?: unknown } | undefined)?.scope;
    const member = members.find((candidate) => candidate.scope === scope);
    if (member === undefined) {
      throw new Error(`Schedule scope must be one of: ${members.map((candidate) => candidate.scope).join(", ")}.`);
    }
    return member;
  };
  const withoutScope = <T extends object>(input: T): T => {
    const { scope: _scope, ...rest } = input as T & { scope?: unknown };
    return rest as T;
  };
  const bind = (member: ScheduleToolsMember) =>
    bindScheduleCollection(member.definition as DefinedDynamicSchedules<any, any, any>);
  const client = (member: ScheduleToolsMember) => schedules(member.definition as DefinedDynamicSchedules<any, any, any>);
  const scopeShape = named
    ? {
        scope: z
          .enum(members.map((member) => member.scope as string) as [string, ...string[]])
          .describe(
            `Which schedules the call acts on. ${members
              .map((member) =>
                member.description === undefined ? `"${member.scope}"` : `"${member.scope}": ${member.description}`
              )
              .join(" ")}`
          ),
      }
    : {};
  const authored = first.definition.inputSchema as unknown;
  const payload = typeof authored === "object" && authored !== null && "_zod" in authored ? (authored as z.ZodType) : z.unknown();
  const createSchema = z.object({ ...scopeShape, name: nameSchema, expression: expressionSchema, payload }).strict();
  const updateSchema = createSchema
    .partial({ expression: true, payload: true })
    .extend({ name: managementName })
    .refine((input) => input.expression !== undefined || input.payload !== undefined, {
      message: "Schedule update requires an expression or replacement payload.",
    });
  const namedSchema = z.object({ ...scopeShape, name: managementName }).strict();
  const listSchema = z
    .object({ ...scopeShape, cursor: z.string().optional(), limit: z.number().int().min(1).max(100).optional() })
    .strict();

  const preface = first.definition.description;
  const define = <INPUT>(
    description: string,
    inputSchema: z.ZodType<INPUT>,
    execute: (input: INPUT) => Promise<unknown>,
    changes = true
  ): ToolDefinition => ({
    description: `${preface ? `${preface}\n\n` : ""}${description}`,
    inputSchema,
    async execute(input: INPUT) {
      if (changes) requirePerson();
      return await execute(input);
    },
  });
  const prefix = `${slug}__`;
  return {
    [`${prefix}create`]: define(
      `Create future work, not an immediate action. The display name may repeat; use the returned unique name for management. ${timingGuidance}`,
      createSchema,
      async (input) => await (await bind(memberOf(input))).create(withoutScope(input))
    ),
    [`${prefix}update`]: define(
      `Replace timing and/or the complete payload of an existing schedule. A payload replacement prepares new work and makes the updating caller its creator; timing-only updates preserve ownership. State and dispatch target are unchanged. Already started work is not cancelled. ${timingGuidance}`,
      updateSchema,
      async (input) => {
        const { name, expression, payload: replacement } = withoutScope(input);
        const bound = await bind(memberOf(input));
        return expression === undefined
          ? await bound.update(name, { payload: replacement })
          : await bound.update(name, { expression, payload: replacement });
      }
    ),
    [`${prefix}get`]: define(
      "Read timing/state; stored payload is not returned.",
      namedSchema,
      async (input) => await (await client(memberOf(input))).get(input.name),
      false
    ),
    [`${prefix}list`]: define(
      "List identity, timing/state, and timestamps; payload is not returned.",
      listSchema,
      async (input) => await (await client(memberOf(input))).list(withoutScope(input)),
      false
    ),
    [`${prefix}enable`]: define(
      "Enable future occurrences.",
      namedSchema,
      async (input) => await (await client(memberOf(input))).enable(input.name)
    ),
    [`${prefix}disable`]: define(
      "Disable future occurrences; already started work is not cancelled.",
      namedSchema,
      async (input) => await (await client(memberOf(input))).disable(input.name)
    ),
    [`${prefix}invoke`]: define(
      "Enqueue an extra occurrence as the stored creator; acceptance is not execution success.",
      namedSchema,
      async (input) => {
        await (await client(memberOf(input))).invoke(input.name);
        return { accepted: true };
      }
    ),
    [`${prefix}delete`]: define(
      "Delete a schedule; already started work is not cancelled.",
      namedSchema,
      async (input) => ({ deleted: await (await client(memberOf(input))).delete(input.name) })
    ),
  };
}
