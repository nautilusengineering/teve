import type { ToolDefinition } from "../define.js";
import { expectObjectRecord, expectOnlyKnownKeys } from "../shared.js";
import { validateScheduleTimezone } from "../vendor/eve/shared/schedule-timezone.js";
import type { ScheduleRunHandler } from "./shims/eve.js";
import { normalizeScheduleCollectionDefinition } from "../vendor/eve/internal/authored-definition/schedule-collection.js";
import type { DynamicSchedulesDefinition } from "../vendor/eve/schedules/subscription.js";
import { namedScopeCollectionName, namedScopeDefinition } from "../vendor/eve/schedules/runtime/named-scope.js";
import {
  isScheduleCollectionDefinition,
  stampScheduleCollectionSource,
} from "../vendor/eve/shared/schedule-collection-definition.js";
import { scheduleCollectionToolPrefix } from "../vendor/eve/shared/schedule-collection-tools.js";
import { scheduleCollectionTools, scheduleScopesTools } from "./tools.js";

const COLLECTION_NAME = /^(?=.{1,64}$)[a-zA-Z0-9_-]+(?:\/[a-zA-Z0-9_-]+)*$/;
const TOOL_NAME_LIMIT = 64;

export interface LoadedSchedules {
  definition: DynamicSchedulesDefinition<any, any, any>;
  logicalPath: string;
}

export interface FixedSchedule {
  cron: string;
  timezone?: string;
  content?: string;
  run?: ScheduleRunHandler;
  logicalPath: string;
}

export interface ScheduleFile {
  logicalPath: string;
  slug: string;
  prefix?: string;
  exported?: unknown;
  markdown?: string;
}

function markdownSchedule(logicalPath: string, source: string): Record<string, unknown> {
  const frontmatter = /^---\r?\n([\s\S]*?)\r?\n---\r?\n?/.exec(source);
  if (frontmatter === null) throw new Error(`${logicalPath} must start with frontmatter that has \`cron\`.`);
  const fields: Record<string, unknown> = {};
  for (const line of (frontmatter[1] ?? "").split(/\r?\n/)) {
    if (line.trim() === "" || line.trim().startsWith("#")) continue;
    const field = /^([A-Za-z_]+):\s*(.*)$/.exec(line);
    if (field === null) throw new Error(`${logicalPath}: the frontmatter line "${line}" is not \`key: value\`.`);
    fields[field[1] as string] = (field[2] as string).trim().replace(/^(["'])(.*)\1$/, "$2");
  }
  if ("run" in fields) {
    throw new Error(`${logicalPath}: a markdown schedule has no \`run\`. Write the schedule as a module to give it a handler.`);
  }
  return { ...fields, content: source.slice(frontmatter[0].length).trim() };
}

/**
 * Checks a schedule with a fixed cron. Adapted from `normalizeScheduleDefinition`
 * in internal/authored-definition/core.ts in vercel/eve@08034cde67d2 (Copyright
 * 2026 Vercel, Inc., Apache-2.0; see src/vendor/eve/LICENSE).
 */
function readFixedSchedule(logicalPath: string, value: unknown): FixedSchedule {
  const shape = `${logicalPath} must give defineSchedule({ cron, content }) or defineSchedule({ cron, run }), or default-export defineDynamicSchedules({ inputSchema, auth, run }).`;
  const record = expectObjectRecord(value, shape);
  expectOnlyKnownKeys(record, ["cron", "timezone", "content", "run"], shape);
  if (typeof record.cron !== "string") throw new Error(shape);
  const cron = record.cron.trim().replace(/\s+/g, " ");
  if (cron.split(" ").length !== 5) throw new Error(`${logicalPath}: \`cron\` must have five fields: minute hour day-of-month month day-of-week.`);
  if (record.content !== undefined && record.run !== undefined) {
    throw new Error(`${logicalPath}: pass either \`content\` (a prompt) or \`run\` (a handler), not both.`);
  }
  const schedule: FixedSchedule = { cron, logicalPath };
  if (record.timezone !== undefined) {
    if (typeof record.timezone !== "string") throw new Error(`${logicalPath}: \`timezone\` must be an IANA timezone.`);
    try {
      schedule.timezone = validateScheduleTimezone(record.timezone);
    } catch (error) {
      throw new Error(`${logicalPath}: ${error instanceof Error ? error.message : String(error)}`);
    }
  }
  if (typeof record.content === "string" && record.content.trim() !== "") schedule.content = record.content.trim();
  else if (typeof record.run === "function") schedule.run = record.run as ScheduleRunHandler;
  else throw new Error(`${logicalPath} must have \`content\` (a prompt) or \`run\` (a handler).`);
  return schedule;
}

export function readSchedules(
  agent: string,
  files: readonly ScheduleFile[],
  toolFiles: ReadonlySet<string>
): {
  fixed: Map<string, FixedSchedule>;
  collections: Map<string, LoadedSchedules>;
  tools: (readonly [string, ToolDefinition])[];
  deferred: (readonly [string, ToolDefinition])[];
  deferredSets: { prefix: string; description?: string }[];
} {
  const fixed = new Map<string, FixedSchedule>();
  const collections = new Map<string, LoadedSchedules>();
  const tools = new Map<string, ToolDefinition>();
  const deferred = new Map<string, ToolDefinition>();
  const deferredSets: { prefix: string; description?: string }[] = [];
  const slots = new Map<string, string>();

  for (const { logicalPath, slug, exported, markdown, prefix = "" } of files) {
    if (!isScheduleCollectionDefinition(exported)) {
      if (!COLLECTION_NAME.test(slug)) {
        throw new Error(
          `${logicalPath}: the name "${slug}" must be 1 to 64 letters, digits, "_" and "-", with "/" only between segments. Rename the file.`
        );
      }
      const other = fixed.get(slug);
      if (other !== undefined) throw new Error(`${other.logicalPath} and ${logicalPath} are both the schedule "${slug}".`);
      fixed.set(
        slug,
        readFixedSchedule(logicalPath, markdown === undefined ? exported : markdownSchedule(logicalPath, markdown))
      );
      continue;
    }
    const authored = normalizeScheduleCollectionDefinition(exported, `${logicalPath} is not a valid dynamic schedules definition.`);
    const scopes = Object.entries(authored.scopes ?? {});
    if (authored.approval !== undefined || scopes.some(([, scope]) => typeof scope === "object" && scope.approval !== undefined)) {
      throw new Error(`${logicalPath} sets \`approval\`, which teve does not support on schedule definitions.`);
    }
    const name = authored.id === undefined ? slug : prefix + authored.id;
    if (!COLLECTION_NAME.test(name)) {
      throw new Error(
        `${logicalPath}: the name "${name}" must be 1 to 64 letters, digits, "_" and "-", with "/" only between segments. Rename the file or set \`id\`.`
      );
    }

    const members =
      authored.scopes === undefined
        ? [{ collection: name, definition: authored as DynamicSchedulesDefinition<any, any, any> }]
        : scopes.map(([scope, entry]) => ({
            collection: prefix + namedScopeCollectionName(name.slice(prefix.length), scope, entry),
            definition: namedScopeDefinition(authored, scope),
            scope,
            ...(typeof entry === "object" && entry.description !== undefined && { description: entry.description }),
          }));
    for (const member of members) {
      if (prefix && !COLLECTION_NAME.test(member.collection)) {
        throw new Error(`${logicalPath}: shorten the mounted schedule name "${member.collection}" to at most 64 characters.`);
      }
      const taken = collections.get(member.collection);
      if (taken !== undefined) {
        throw new Error(
          `${taken.logicalPath} and ${logicalPath} both store their schedules under the name "${member.collection}". Set a different \`id\` on one of them, or rename its file.`
        );
      }
      stampScheduleCollectionSource(member.definition, {
        application: agent,
        collection: member.collection,
        logicalPath,
        sourceId: logicalPath,
      });
      collections.set(member.collection, { definition: member.definition, logicalPath });
    }

    if (authored.tool === false) continue;
    const slot = scheduleCollectionToolPrefix(name);
    const other = slots.get(slot);
    if (other !== undefined) {
      throw new Error(`${other} and ${logicalPath} both name their tools "${slot}". Set a different \`id\` on one of them, or rename its file.`);
    }
    slots.set(slot, logicalPath);
    if (toolFiles.has(slot)) continue;
    const built =
      authored.scopes === undefined
        ? scheduleCollectionTools(authored, name)
        : scheduleScopesTools(members as Parameters<typeof scheduleScopesTools>[0], slot);
    for (const [toolName, tool] of Object.entries(built)) {
      if (toolName.length > TOOL_NAME_LIMIT) {
        throw new Error(
          `${logicalPath}: the tool name "${toolName}" has more than ${TOOL_NAME_LIMIT} characters. Set a shorter \`id\`, or rename the file.`
        );
      }
      (authored.tool === "deferred" ? deferred : tools).set(toolName, tool);
    }
    if (authored.tool === "deferred") {
      deferredSets.push({
        prefix: `${slot}__`,
        ...(authored.description !== undefined && { description: authored.description }),
      });
    }
  }
  for (const [name, schedule] of fixed) {
    const dynamic = collections.get(name);
    if (dynamic !== undefined) {
      throw new Error(
        `${dynamic.logicalPath} and ${schedule.logicalPath} both have the name "${name}". Set a different \`id\` on the dynamic schedules definition, or rename one of the files.`
      );
    }
  }
  return { fixed, collections, tools: [...tools], deferred: [...deferred], deferredSets };
}
