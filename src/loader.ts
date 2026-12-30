import { isDefinedModel, modelSignInName, type DefinedModel } from "./model-credentials.js";
import { readSessionUsageLimit, type SessionUsageLimitConfig } from "./session-budget.js";
import { discoverExtensions, importExtension, MODULE_FILE, type ExtensionMount, type ProjectInstructions } from "./extensions.js";
import type { ChildBinding } from "./execution/tasks/types.js";
import { authoredClientSchema } from "./client-tool-schema.js";
import { checkApprovalDefinition, parseApprovalTimeout } from "./approval/evaluation.js";
import { createHash } from "node:crypto";
import { existsSync, readdirSync, readFileSync, rmSync, statSync } from "node:fs";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { msToNumber } from "@temporalio/common/lib/time.js";
import { asSchema, jsonSchema, type ModelMessage, type Schema } from "ai";
import { build, type BuildFailure, formatMessages } from "esbuild";
import { COMPACTION_STRATEGIES, type CompactionSettings, type CompactionStrategy, DEFAULT_COMPACTION_THRESHOLD } from "./compaction.js";
import {
  type AgentConfig,
  type RemoteAgentDefinition,
  type QueueAgentDefinition,
  type Dynamic,
  type DynamicContext,
  type DynamicModelSelection,
  type InstructionsDefinition,
  isAuthoredWorkflowTool,
  isDisabledTool,
  isDynamic,
  MODEL_REASONING_LEVELS,
  type SkillDefinition,
  type TeveConfig,
  type ToolDefinition,
  type ClientToolDefinition,
  type WorkflowToolDefinition,
} from "./define.js";
import { clearConnectionRuntimeCaches } from "./connections/runtime.js";
import { assertJsonBudget, checkDynamicDefinition, digest, DynamicDefinitionError, plainJson } from "./dynamic-step.js";
import { CACHE_TTL_MS, KEEP_WARM_INTERVAL_MS, KEEP_WARM_MAX_IDLE_MS, type KeepWarmSettings } from "./keep-warm.js";
import { type AgentLocation, findProject } from "./project.js";
import {
  ANTHROPIC_PROMPT_CACHE_TTLS,
  type AgentPromptCacheDefinition,
  type AnthropicPromptCacheTtl,
  type ModelProviderOptions,
} from "./prompt-cache.js";
import { type ChannelDefinition, channelDefinition } from "./channels/shims/channel.js";
import {
  CALL_TIMEOUT_MS, CALL_TOOL_NAME, catalogToolManifests, connectionIndex, deferredToolIndex,
  SEARCH_TOOL_NAME, subscriptionIndex, subscriptionSources,
} from "./connections/catalog.js";
import { subscriptionTools as builtInSubscriptionTools, subscriptionToolSource } from "./subscriptions/tools.js";
import type { ResolvedConnectionDefinition } from "./connections/shims/eve.js";
import { isEveTool, requiresSandbox, SANDBOX_TOOLS, workflowToolKind } from "./sandbox/builtin-tools.js";
import { AgentSandbox, buildSandboxResources, type SandboxDefinition } from "./sandbox/runtime.js";
import { type MemoryDefinition, memorySlotManifest, readMemory } from "./memory.js";
import { type LoadedHook, readHook } from "./hooks/runtime.js";
import type { HookEventKey } from "./hooks/types.js";
import { type FixedSchedule, type LoadedSchedules, readSchedules } from "./schedules/load.js";
import { canonicalJson, expectObjectRecord, expectOnlyKnownKeys } from "./shared.js";
import { WEB_SEARCH_TOOL_NAME } from "./tools/provider-tool-id.js";
import {
  defaultWebSearch,
  isWebSearchToolDefinition,
  WEB_SEARCH_TOOL_DESCRIPTION,
  type WebSearchToolDefinition,
} from "./vendor/eve/tools/provided/web-search.js";
import { WEB_SEARCH_FALLBACK_PROVIDERS, WEB_SEARCH_PROVIDERS } from "./vendor/eve/shared/web-search.js";
import webFetch from "./tools/web_fetch.js";
import { type AgentManifest, type DeferredTarget, sessionNameOfWorkflowId, STRUCTURED_OUTPUTS, type StructuredOutput, type TurnRef } from "./types.js";
import rootAgentTool, { type AgentToolModelResolver } from "./tools/agent.js";
import { type ConditionalAgent, readHttpAgent, readQueueAgent, resolveSpecialist } from "./subagents/definition.js";
import { internalAgentName, isInternalAgent, requireNativeTasks, specialistEntries } from "./subagents/discovery.js";
import { readProgramSigningKeys } from "./execution/code-mode/signing-keys.js";
import { programOptions } from "./execution/code-mode/tool.js";
import { agentModels } from "./execution/tasks/schema.js";
import { taskOwner } from "./execution/tasks/table.js";
import { isTaskRead, taskTools } from "./execution/tasks/tools.js";
import { TASK_CANCEL, TASK_WAIT, type TaskTarget } from "./execution/tasks/types.js";
import {
  assertNotConnectionOwned, assertStaticConnectionOwnership, connectionToolName,
} from "./vendor/eve/shared/connection-ownership.js";
import { defineSandbox } from "./vendor/eve/definitions/authoring/sandbox.js";
import { DefaultSandbox } from "./vendor/eve/sandbox/providers/default.js";
import { isSandboxEnvironment, type SandboxSelector } from "./vendor/eve/context/sandbox-environment.js";
import { normalizeAuthorizationSpec } from "./vendor/eve/shared/validate-authorization.js";

const TEST_FILE = /\.(test|spec)\./;
const NAME = /^[A-Za-z0-9][A-Za-z0-9_-]{0,63}$/;
const SKILL_TOOL = "load_skill";
const SANDBOX_FILE = /^sandbox\.(ts|mts|js|mjs)$/;
const INSTRUCTIONS_FILE = /^instructions\.(md|ts|mts|js|mjs)$/;
const DYNAMIC_MODEL = "(dynamic)";
const ENDS_TURN_NOTE =
  "Calling this tool ends your turn once it succeeds, after any other tool calls in the same step finish: do not write a reply, and you will not see those calls' results. If it fails, you will see the error and can continue.";
const RESOLVED_KEPT = 256;
const MEMOS_KEPT = 1_024;
const SANDBOX_SELECTOR = Symbol.for("eve.sandbox-selector");
const PARENT_SANDBOX = Symbol.for("eve.sandbox-parent-definition");

export interface Skill {
  name: string;
  description: string;
  content: string;
  dir?: string;
}

type AuthoredTool = ToolDefinition | WorkflowToolDefinition | ClientToolDefinition;
type DeferredTool = LoadedTool & { definition: ToolDefinition | WorkflowToolDefinition; inputSchema: Record<string, unknown> };

export interface LoadedTool {
  definition: AuthoredTool;
  schema: Schema<unknown>;
  source?: string;
  builtin?: boolean;
}

export interface LoadedAgent {
  sessionUsageLimit?: SessionUsageLimitConfig | false;
  approval?: AgentConfig["approval"];
  rootApproval?: AgentConfig["approval"];
  approvalRevision(): string;
  approvalPolicyDigest?: string;
  manifest: AgentManifest;
  authRevision?: string;
  credentialedModel?: DefinedModel;
  channels: Map<string, ChannelDefinition<any, any>>;
  connections: ResolvedConnectionDefinition[];
  dynamicConnectionSources?: readonly string[];
  schedules: Map<string, LoadedSchedules>;
  fixedSchedules: Map<string, FixedSchedule>;
  deferred: Map<string, DeferredTool>;
  tools: Map<string, LoadedTool>;
  skills: Skill[];
  sandbox?: AgentSandbox;
  dynamicToolSandbox?: () => AgentSandbox;
  hasDynamicTools?: true;
  memory: Map<string, MemoryDefinition>;
  hooks: LoadedHook[];
  projectInstructions?: ProjectInstructions;
  promptCache?: AgentPromptCacheDefinition;
  keepWarm?: KeepWarmSettings;
  toolSourceDigest?: (source: string) => string | undefined;
  toolBundleDigest?: (source: string) => string | undefined;
  dynamic?: { cadence: "turn" | "step"; revision: string; perStep?: boolean; prepare?: boolean; stop?: boolean };
  prepareStep?: AgentConfig["prepareStep"];
  stopWhen?: AgentConfig["stopWhen"];
  resolve?: (turn: DynamicTurn, model?: ChildBinding["model"]) => Promise<LoadedAgent>;
  children?: Map<string, LoadedAgent>;
  dynamicSpecialist?: Dynamic<unknown>;
  remoteAgents?: ReadonlyMap<string, QueueAgentDefinition>;
  httpAgents?: ReadonlyMap<string, RemoteAgentDefinition>;
  specialist?: Pick<TaskTarget, "description" | "exposed">;
}

export interface DynamicTurn {
  context: Omit<DynamicContext, "memo" | "model">;
  memo(file: string): DynamicContext["memo"];
  log(message: string): void;
  optedIn?: boolean;
  specialistModel?: string;
  restore?: { source: string; model: string; sandbox?: boolean };
}

export interface ResolveTurn {
  loaded?: { name: string; agent: LoadedAgent };
  child?: ChildBinding;
  sessionId: string;
  turn: TurnRef;
  messages(): Promise<ModelMessage[]>;
  abortSignal: AbortSignal;
  dynamic?: DynamicTurn;
}

interface DynamicFile<T> {
  prefix?: string;
  shadowed?: ReadonlySet<string>;
  file: string;
  slug: string;
  dynamic: Dynamic<T | Record<string, T> | null | undefined>;
}

interface ImportedModule {
  exports: { default?: unknown; [name: string]: unknown };
  file: string;
}

async function importModules(root: string, outDir: string, files: string[]): Promise<Map<string, ImportedModule>> {
  if (files.length === 0) return new Map();
  const result = await build({
    entryPoints: files,
    absWorkingDir: root,
    outdir: outDir,
    outbase: root,
    bundle: true,
    splitting: true,
    format: "esm",
    platform: "node",
    target: "node24",
    packages: "external",
    entryNames: "[dir]/[name]-[hash]",
    chunkNames: "chunks/[name]-[hash]",
    metafile: true,
    logLevel: "silent",
  }).catch(async (failure: BuildFailure) => {
    const messages = await formatMessages(failure.errors ?? [], { kind: "error", color: false });
    throw new Error(messages.join("\n").trim() || String(failure));
  });

  const entries = await Promise.all(
    Object.entries(result.metafile.outputs)
      .filter(([, output]) => output.entryPoint !== undefined)
      .map(async ([outFile, output]) => {
        const exports = (await import(pathToFileURL(path.resolve(root, outFile)).href)) as ImportedModule["exports"];
        return [path.resolve(root, output.entryPoint as string), { exports, file: outFile }] as const;
      })
  );
  return new Map(entries);
}

const listFiles = (dir: string) =>
  existsSync(dir) ? readdirSync(dir).filter((name) => statSync(path.join(dir, name)).isFile()) : [];

const listTree = (dir: string): string[] =>
  existsSync(dir)
    ? readdirSync(dir, { recursive: true, withFileTypes: true })
        .filter((entry) => entry.isFile())
        .map((entry) => path.relative(dir, path.join(entry.parentPath, entry.name)))
        .toSorted()
    : [];

function parseMarkdown(source: string): { description?: string; body: string } {
  const match = /^---\r?\n([\s\S]*?)\r?\n---\r?\n?/.exec(source);
  if (!match) return { body: source.trim() };
  const description = /^description:\s*(.+)$/m.exec(match[1] ?? "")?.[1]?.trim().replace(/^(["'])(.*)\1$/, "$2");
  return { description, body: source.slice(match[0].length).trim() };
}

function readSkills(dir: string): Skill[] {
  if (!existsSync(dir)) return [];
  return readdirSync(dir)
    .sort()
    .flatMap((entry) => {
      const packaged = path.join(dir, entry, "SKILL.md");
      const file = entry.endsWith(".md") ? path.join(dir, entry) : existsSync(packaged) ? packaged : undefined;
      if (!file) return [];
      const name = entry.replace(/\.md$/, "");
      if (!NAME.test(name)) throw new Error(`Skill name "${name}" must be letters, digits, "_" or "-".`);
      const parsed = parseMarkdown(readFileSync(file, "utf8"));
      const firstLine = parsed.body.split("\n").find((line) => line.trim() !== "") ?? name;
      return [
        {
          name,
          description: parsed.description ?? firstLine.slice(0, 200),
          content: parsed.body,
          ...(file === packaged ? { dir: path.join(dir, entry) } : {}),
        },
      ];
    });
}

export function toSchema(input: ToolDefinition["inputSchema"]): Schema<unknown> {
  const isAiSdkSchema = typeof input === "object" && Symbol.for("vercel.ai.schema") in input;
  if (typeof input === "function" || isAiSdkSchema || "~standard" in input) {
    return asSchema(input as Parameters<typeof asSchema>[0]);
  }
  return jsonSchema(input as Parameters<typeof jsonSchema>[0]);
}

export function activityLabelOf(definition: AuthoredTool) {
  try {
    const label = definition.label;
    if (label === false) return { activityLabel: "hidden" as const };
    if (label) return { activityLabel: "dynamic" as const };
  } catch {}
  return {};
}

export function checkEndsTurn(definition: AuthoredTool, label: string, harness: AgentConfig["harness"]): void {
  if (definition.endsTurn !== undefined && typeof definition.endsTurn !== "boolean" && typeof definition.endsTurn !== "function") {
    throw new Error(`${label}: "endsTurn" must be a boolean or a function.`);
  }
  if (definition.endsTurn && (harness === "claude-code" || definition.execute === undefined || workflowToolKind(definition))) {
    throw new Error(`${label}: "endsTurn" requires a tool that executes on the native harness.`);
  }
}

export function endsTurnMode(definition: AuthoredTool, applies: boolean): DeferredTarget["endsTurn"] {
  if (!applies || !definition.endsTurn) return undefined;
  return typeof definition.endsTurn === "function" ? "conditional" : true;
}

export const endsTurnDescription = (description: string, endsTurn: boolean) =>
  endsTurn ? `${description}\n\n${ENDS_TURN_NOTE}` : description;

function skillTool(skills: Skill[], inSandbox: boolean): ToolDefinition<{ name: string }> {
  return {
    description: "Load a skill's full instructions by name.",
    readOnly: true,
    inputSchema: {
      type: "object",
      properties: { name: { type: "string", enum: skills.map((skill) => skill.name) } },
      required: ["name"],
      additionalProperties: false,
    },
    execute(input) {
      const skill = skills.find((candidate) => candidate.name === input.name);
      if (!skill) throw new Error(`No skill named "${input.name}". Skills: ${skills.map((s) => s.name).join(", ")}.`);
      const hasFiles = inSandbox && skill.dir !== undefined && readdirSync(skill.dir).length > 1;
      return hasFiles
        ? `${skill.content}\n\nThe files of this skill are in $HOME/.agents/skills/${skill.name}/ in the sandbox.`
        : skill.content;
    },
  };
}

const isDirectory = (target: string) => existsSync(target) && statSync(target).isDirectory();

function findSandboxFile(dir: string, relative: string): string | null | undefined {
  const sandboxDir = path.join(dir, "sandbox");
  const beside = listFiles(dir).find((name) => SANDBOX_FILE.test(name));
  if (!isDirectory(sandboxDir)) return beside ? path.join(dir, beside) : undefined;
  if (beside) {
    throw new Error(`${relative}/${beside} and ${relative}/sandbox/ both exist. Move the file to ${relative}/sandbox/sandbox.ts.`);
  }
  const inside = listFiles(sandboxDir).find((name) => SANDBOX_FILE.test(name));
  return inside ? path.join(sandboxDir, inside) : null;
}

function readSandboxDefinition(root: string, file: string, module: ImportedModule | undefined): SandboxDefinition {
  const logicalPath = path.relative(root, file);
  const selector = module?.exports.default;
  if (typeof selector !== "function" || Reflect.get(selector, SANDBOX_SELECTOR) !== true) {
    throw new Error(`${logicalPath} must default-export defineSandbox(() => environment.open()).`);
  }
  if (Reflect.get(selector, PARENT_SANDBOX) === true) {
    throw new Error(`${logicalPath} uses defineParentSandbox(), which shares a parent agent's sandbox. teve requires independent sandboxes.`);
  }
  const environment = module?.exports.environment;
  if (!isSandboxEnvironment(environment)) {
    throw new Error(
      `${logicalPath} must export the environment that its selector opens: export const environment = DefaultSandbox.environment().`
    );
  }
  // As in eve, only the sandbox file's own source names its template. A change to a file that it imports builds
  // no new template. Put what the template depends on in the sandbox file, or in the environment's options.
  const revision = createHash("sha256").update("sandbox-source\0").update(readFileSync(file)).digest("hex");
  return { selector: selector as SandboxSelector, environment, logicalPath, revision };
}

function defaultSandboxDefinition(logicalPath: string): SandboxDefinition {
  const environment = DefaultSandbox.environment();
  return { selector: defineSandbox(() => environment.open()), environment, logicalPath, revision: "default" };
}

const UNSUPPORTED_CONNECTION_FIELDS = ["experimental", "forwardPrincipal", "instanceKey", "toolCall"];

const isConnectionDefinition = (value: unknown): value is Record<string, unknown> =>
  value !== null && typeof value === "object" && !Array.isArray(value) &&
  typeof (value as Record<string, unknown>).url === "string" &&
  typeof (value as Record<string, unknown>).description === "string";

function readConnection(logicalPath: string, name: string, exported: unknown): ResolvedConnectionDefinition {
  const definition = (exported ?? {}) as Record<string, unknown>;
  if (typeof definition.url !== "string" || typeof definition.description !== "string") {
    throw new Error(`${logicalPath} must default-export defineMcpClientConnection({ url, description }).`);
  }
  if (!NAME.test(name)) throw new Error(`Connection name "${name}" must be letters, digits, "_" or "-".`);
  const unsupported = UNSUPPORTED_CONNECTION_FIELDS.find((field) => definition[field] !== undefined);
  if (unsupported !== undefined) throw new Error(`${logicalPath} sets \`${unsupported}\`, which teve does not support.`);
  const { auth } = definition;
  checkApprovalDefinition(definition.approval, logicalPath);
  return {
    ...(definition.approval !== undefined && { approval: definition.approval as ResolvedConnectionDefinition["approval"] }),
    connectionName: name,
    description: definition.description,
    url: definition.url,
    protocol: "mcp",
    ...(auth !== undefined && {
      authorization:
        typeof auth === "function"
          ? (auth as ResolvedConnectionDefinition["authorization"])
          : normalizeAuthorizationSpec(auth, `${logicalPath}:`),
    }),
    ...(definition.headers !== undefined && { headers: definition.headers as ResolvedConnectionDefinition["headers"] }),
    ...(definition.tools !== undefined && { tools: definition.tools as ResolvedConnectionDefinition["tools"] }),
    ...(typeof definition.protocolVersionDiscovery === "boolean" && {
      protocolVersionDiscovery: definition.protocolVersionDiscovery,
    }),
  };
}

function findInstructionFiles(dir: string, relative: string, optional = false): string[] {
  const roots = listFiles(dir)
    .filter((name) => INSTRUCTIONS_FILE.test(name))
    .toSorted();
  if (roots.length > 1) throw new Error(`${relative} has ${roots.join(" and ")}. Keep one of them.`);
  const folder = path.join(dir, "instructions");
  const inFolder = listFiles(folder)
    .filter((name) => (name.endsWith(".md") || MODULE_FILE.test(name)) && !TEST_FILE.test(name))
    .toSorted();
  const files = [...roots.map((name) => path.join(dir, name)), ...inFolder.map((name) => path.join(folder, name))];
  if (files.length === 0 && !optional) throw new Error(`${relative}/instructions.md is missing.`);
  return files;
}

interface InstructionEntry {
  key: string;
  content: string;
  role: "system" | "user";
  cache: boolean;
}

function readInstructions(logicalPath: string, value: unknown): InstructionEntry {
  const definition = value as Partial<InstructionsDefinition> | null | undefined;
  if (typeof definition?.content !== "string") {
    throw new Error(`${logicalPath} must give defineInstructions({ content }).`);
  }
  if (definition.role !== undefined && definition.role !== "system" && definition.role !== "user") {
    throw new Error(`${logicalPath} sets \`role: "${String(definition.role)}"\`. Instructions role must be "system" or "user".`);
  }
  if (definition.cache !== undefined && typeof definition.cache !== "boolean") {
    throw new Error(`${logicalPath}: "cache" must be a boolean.`);
  }
  const role = definition.role ?? "system";
  if (role === "user" && definition.cache !== undefined) {
    throw new Error(`${logicalPath}: "cache" only applies to system instructions.`);
  }
  return { key: logicalPath, content: definition.content.trim(), role, cache: definition.cache ?? true };
}

const isSkillDefinition = (value: unknown): value is SkillDefinition =>
  typeof (value as SkillDefinition | null)?.content === "string";

function readSkill(logicalPath: string, name: string, value: unknown): Skill {
  if (!NAME.test(name)) throw new Error(`Skill name "${name}" must be letters, digits, "_" or "-".`);
  const definition = value as (SkillDefinition & Record<string, unknown>) | null | undefined;
  if (typeof definition?.content !== "string" || typeof definition.description !== "string") {
    throw new Error(`${logicalPath} must give defineSkill({ description, content }).`);
  }
  const unsupported = ["files", "deferred"].find((field) => definition[field] !== undefined);
  if (unsupported !== undefined) {
    throw new Error(
      `${logicalPath} sets \`${unsupported}\`, which teve does not support. A skill with files is a skills/<name>/ directory.`
    );
  }
  return { name, description: definition.description, content: definition.content.trim() };
}

function isToolDefinition(value: unknown): value is AuthoredTool {
  if (value === null || typeof value !== "object" || Array.isArray(value)) return false;
  const definition = value as Partial<ToolDefinition>;
  return typeof definition.description === "string" && definition.inputSchema !== undefined &&
    (typeof definition.execute === "function" || definition.outputSchema !== undefined);
}

function dynamicEntries<T>(
  source: DynamicFile<T>,
  result: T | Record<string, T> | null | undefined,
  isOne: (value: unknown) => value is T
): [name: string, definition: T][] {
  if (result === null || result === undefined) return [];
  if (isOne(result)) return [[source.slug, result]];
  if (typeof result !== "object" || Array.isArray(result)) {
    throw new Error(`${source.file} must return a definition, an object of definitions by name, or null.`);
  }
  return Object.entries(result).flatMap(([key, definition]): [string, T][] => {
    if (source.prefix && !NAME.test(key)) throw new Error(`${source.file}: invalid extension member name "${key}".`);
    const name = (source.prefix ?? "") + key;
    return source.shadowed?.has(name) ? [] : [[name, definition]];
  });
}

/**
 * Checks `modelOptions.promptCache`. From internal/authored-definition/core.ts in vercel/eve@08034cde67d2
 * (Copyright 2026 Vercel, Inc., Apache-2.0; see src/vendor/eve/LICENSE).
 */
function normalizeAgentPromptCache(value: unknown, message: string): AgentPromptCacheDefinition {
  const record = expectObjectRecord(value, `${message} "modelOptions.promptCache" must be an object.`);
  expectOnlyKnownKeys(record, ["anthropic"], `${message} In "modelOptions.promptCache":`);
  if (record.anthropic === undefined) return {};

  const anthropic = expectObjectRecord(record.anthropic, `${message} "modelOptions.promptCache.anthropic" must be an object.`);
  expectOnlyKnownKeys(anthropic, ["ttl"], `${message} In "modelOptions.promptCache.anthropic":`);
  const ttl = anthropic.ttl;
  if (ttl === undefined) return { anthropic: {} };
  if (!ANTHROPIC_PROMPT_CACHE_TTLS.includes(ttl as AnthropicPromptCacheTtl)) {
    throw new Error(
      `${message} "modelOptions.promptCache.anthropic.ttl" must be "5m" or "1h"; received ${JSON.stringify(ttl)}.`
    );
  }
  return { anthropic: { ttl: ttl as AnthropicPromptCacheTtl } };
}

/**
 * Provider-option validation is adapted from internal/authored-module.ts in vercel/eve@08034cde67d2.
 * Copyright 2026 Vercel, Inc., Apache-2.0; see src/vendor/eve/LICENSE.
 */
function expectProviderOptions(value: unknown, message: string): ModelProviderOptions {
  const problem = `${message} "modelOptions.providerOptions" must be an object that has a JSON object for each provider's name.`;
  const record = expectObjectRecord(value, problem);
  const providerOptions: ModelProviderOptions = {};
  for (const [key, entryValue] of Object.entries(record)) {
    const entry = expectObjectRecord(entryValue, problem);
    let json: string | undefined;
    try {
      json = JSON.stringify(entry);
    } catch {
    }
    if (json === undefined) throw new Error(problem);
    providerOptions[key] = JSON.parse(json) as ModelProviderOptions[string];
  }
  return providerOptions;
}

function readKeepWarm(value: unknown, ttl: AnthropicPromptCacheTtl, message: string): KeepWarmSettings | undefined {
  const name = '"modelOptions.promptCacheKeepWarm"';
  if (value === undefined || value === false) return undefined;
  const record = value === true ? {} : expectObjectRecord(value, `${message} ${name} must be true, false, or an object.`);
  expectOnlyKnownKeys(record, ["interval", "maxIdle"], `${message} In ${name}:`);
  const milliseconds = (key: "interval" | "maxIdle", standard: number): number => {
    if (record[key] === undefined) return standard;
    let ms = Number.NaN;
    try {
      ms = msToNumber(record[key] as Parameters<typeof msToNumber>[0]);
    } catch {
    }
    if (!(ms > 0)) {
      throw new Error(
        `${message} ${name}.${key} must be a duration above zero, such as "50 minutes"; received ${JSON.stringify(record[key])}.`
      );
    }
    return ms;
  };
  const ttlMs = CACHE_TTL_MS[ttl];
  const intervalMs = milliseconds("interval", KEEP_WARM_INTERVAL_MS[ttl]);
  if (intervalMs >= ttlMs) {
    throw new Error(
      `${message} ${name}.interval must be shorter than the cache lives, which is ${ttl === "1h" ? "1 hour" : "5 minutes"} with ttl "${ttl}"; received ${JSON.stringify(record.interval)}.`
    );
  }
  return { intervalMs, maxIdleMs: milliseconds("maxIdle", KEEP_WARM_MAX_IDLE_MS[ttl]), ttlMs };
}

function readModelOptions(
  logicalPath: string,
  config: AgentConfig
): NonNullable<DynamicModelSelection["modelOptions"]> & { keepWarm?: KeepWarmSettings } {
  if (config.modelOptions === undefined) return {};
  const message = `${logicalPath}:`;
  const record = expectObjectRecord(config.modelOptions, `${message} "modelOptions" must be an object.`);
  expectOnlyKnownKeys(record, ["promptCache", "promptCacheKeepWarm", "providerOptions", "experimentalCacheAwareWaits"], `${message} In "modelOptions":`);
  const { experimentalCacheAwareWaits } = record;
  if (experimentalCacheAwareWaits !== undefined && typeof experimentalCacheAwareWaits !== "boolean") {
    throw new Error(`${message} "modelOptions.experimentalCacheAwareWaits" must be a boolean.`);
  }
  const promptCache = record.promptCache === undefined ? undefined : normalizeAgentPromptCache(record.promptCache, message);
  const keepWarm = readKeepWarm(record.promptCacheKeepWarm, promptCache?.anthropic?.ttl ?? "5m", message);
  return {
    ...(promptCache !== undefined && { promptCache }),
    ...(experimentalCacheAwareWaits !== undefined && { experimentalCacheAwareWaits }),
    ...(record.providerOptions !== undefined && { providerOptions: expectProviderOptions(record.providerOptions, message) }),
    ...(keepWarm !== undefined && { keepWarm }),
  };
}

function readStructuredOutput(logicalPath: string, config: AgentConfig): "provider" | undefined {
  const { structuredOutput } = config;
  if (structuredOutput === undefined) return undefined;
  if (!STRUCTURED_OUTPUTS.includes(structuredOutput as StructuredOutput)) {
    throw new Error(
      `${logicalPath}: \`structuredOutput\` must be "reply-tool" or "provider"; received ${JSON.stringify(structuredOutput)}.`
    );
  }
  return structuredOutput === "provider" ? "provider" : undefined;
}

function readCompaction(logicalPath: string, config: AgentConfig): CompactionSettings | undefined {
  if (config.compaction === false) return undefined;
  const {
    threshold = DEFAULT_COMPACTION_THRESHOLD,
    afterTurnThreshold,
    backgroundThreshold,
    model,
    maxOutputTokens,
    reasoning,
    contextWindow,
    strategy,
  } = config.compaction ?? {};
  if (typeof threshold !== "number" || !(threshold > 0 && threshold <= 1)) {
    throw new Error(`${logicalPath}: \`compaction.threshold\` must be a number above 0 and at most 1.`);
  }
  if (
    afterTurnThreshold !== undefined &&
    (typeof afterTurnThreshold !== "number" || !(afterTurnThreshold > 0 && afterTurnThreshold <= threshold))
  ) {
    throw new Error(
      `${logicalPath}: \`compaction.afterTurnThreshold\` must be a number above 0 and at most \`compaction.threshold\`.`
    );
  }
  if (
    backgroundThreshold !== undefined &&
    (typeof backgroundThreshold !== "number" || !(backgroundThreshold > 0 && backgroundThreshold < threshold))
  ) {
    throw new Error(
      `${logicalPath}: \`compaction.backgroundThreshold\` must be a number above 0 and below \`compaction.threshold\`.`
    );
  }
  if (
    maxOutputTokens !== undefined &&
    (!Number.isSafeInteger(maxOutputTokens) || maxOutputTokens <= 0)
  ) {
    throw new Error(`${logicalPath}: \`compaction.maxOutputTokens\` must be a positive integer.`);
  }
  if (
    reasoning !== undefined &&
    !(MODEL_REASONING_LEVELS as readonly string[]).includes(reasoning)
  ) {
    throw new Error(`${logicalPath}: \`compaction.reasoning\` must be a valid reasoning level.`);
  }
  if (contextWindow !== undefined && !(Number.isInteger(contextWindow) && contextWindow > 0)) {
    throw new Error(`${logicalPath}: \`compaction.contextWindow\` must be a number of tokens.`);
  }
  if (strategy !== undefined && !COMPACTION_STRATEGIES.includes(strategy as CompactionStrategy)) {
    throw new Error(
      `${logicalPath}: \`compaction.strategy\` must be "auto", "native", or "text"; received ${JSON.stringify(strategy)}.`
    );
  }
  if (model !== undefined && typeof model !== "string") {
    throw new Error(`${logicalPath}: "compaction.model" takes a model ID.`);
  }
  if (strategy === "native" && model !== undefined) {
    throw new Error(`${logicalPath}: \`compaction.strategy: "native"\` cannot be combined with \`compaction.model\`.`);
  }
  return {
    threshold,
    ...(afterTurnThreshold !== undefined && { afterTurnThreshold }),
    ...(backgroundThreshold !== undefined && { backgroundThreshold }),
    ...(model !== undefined && { model }),
    ...(maxOutputTokens !== undefined && { maxOutputTokens }),
    ...(reasoning !== undefined && { reasoning }),
    ...(contextWindow !== undefined && { contextWindow }),
    ...(strategy !== undefined && { strategy }),
  };
}

interface AgentEntry {
  file: string;
  slug: string;
  logicalPath: string;
  prefix: string;
  mount?: ExtensionMount;
  override?: boolean;
  shadowed?: ReadonlySet<string>;
  skill?: Skill;
  exported?: unknown;
}

function agentEntries(dir: string, relative: string, child?: "copy" | "specialist", mount?: ExtensionMount, override = false) {
  const prefix = mount ? `${mount.name}__` : "";
  const base = mount ? `${relative}/extensions/${mount.name}${override ? "/overrides" : ""}` : relative;
  const entry = (file: string, name: string): AgentEntry => ({
    file,
    slug: prefix + name.split(path.sep).join("/"),
    logicalPath: `${base}/${path.relative(dir, file).split(path.sep).join("/")}`,
    prefix, mount, override,
  });
  const entries = (slot: string, recursive = false) => {
    const folder = path.join(dir, slot);
    const files = recursive ? listTree(folder) : listFiles(folder).toSorted();
    return files.filter((file) => !TEST_FILE.test(file) && !/\.d\.m?ts$/.test(file))
      .flatMap((file) => {
        if (!MODULE_FILE.test(file) && !(slot === "schedules" && file.endsWith(".md"))) {
          if (!recursive) return [];
          const reason = slot === "hooks" ? "a hook must be a module." : "a schedule is a markdown file or a module.";
          throw new Error(`${base}/${slot}/${file}: ${reason}`);
        }
        return [entry(path.join(folder, file), file.replace(/\.(md|ts|mts|js|mjs)$/, ""))];
      });
  };
  const skills = readSkills(path.join(dir, "skills")).map((skill) => {
    const file = skill.dir ? path.join(skill.dir, "SKILL.md") : path.join(dir, "skills", skill.name + ".md");
    const source = entry(file, skill.name);
    if (!NAME.test(source.slug)) throw new Error(`${source.logicalPath}: invalid mounted skill name "${source.slug}".`);
    return { ...source, skill: { ...skill, name: source.slug } };
  });
  return {
    tools: entries("tools"),
    skills: [...skills, ...entries("skills")],
    connections: entries("connections"),
    channels: child === "copy" ? [] : entries("channels"),
    schedules: child === "copy" ? [] : entries("schedules", true),
    hooks: child === "copy" ? [] : entries("hooks", true),
    instructions: findInstructionFiles(dir, base, !!mount || child === "specialist").map((file) => entry(file, "")),
    specialists: child === "copy" ? [] : specialistEntries(dir).map(({ target, dir }) => entry(dir, target)),
  };
}

type AgentEntries = ReturnType<typeof agentEntries>;

function mergeEntries(target: AgentEntries, additions: AgentEntries) {
  for (const key of Object.keys(target) as (keyof AgentEntries)[]) {
    if (key === "instructions" || key === "hooks") {
      target[key].push(...additions[key]);
      continue;
    }
    const taken = new Set(target[key].map(({ slug }) => slug));
    const seen = new Set<string>();
    for (const entry of additions[key]) {
      if (seen.has(entry.slug)) throw new Error(`${entry.logicalPath}: duplicate ${key} entry "${entry.slug}".`);
      seen.add(entry.slug);
      if (!taken.has(entry.slug)) target[key].push({ ...entry, shadowed: taken });
    }
  }
}

async function loadAgent(
  root: string, location: AgentLocation, log: (message: string) => void,
  child?: "copy" | "specialist", parentPolicy?: { approval: NonNullable<AgentConfig["approval"]>; revision: () => string },
  parent?: Pick<AgentEntry, "mount" | "logicalPath">,
  inheritedBudget?: { limit: SessionUsageLimitConfig | false; revision: () => string },
): Promise<LoadedAgent> {
  const relative = parent?.logicalPath ?? (path.relative(root, location.dir) || ".");

  const agentFile = listFiles(location.dir).find((name) => /^agent\.(ts|mts|js|mjs)$/.test(name));
  if (!agentFile) throw new Error(`${relative}/agent.ts is missing.`);

  const sandboxFile = findSandboxFile(location.dir, relative);
  const memoryDir = path.join(location.dir, "memory");
  const memoryDirFiles = listFiles(memoryDir).filter((name) => MODULE_FILE.test(name) && !TEST_FILE.test(name));
  const memoryFile = listFiles(location.dir).find((name) => /^memory\.(ts|mts|js|mjs)$/.test(name));
  if (memoryFile !== undefined && memoryDirFiles.length > 0) {
    throw new Error(`${relative} has both ${memoryFile} and a memory/ directory. Use one of them.`);
  }
  const memoryFiles: [slot: string, file: string, logicalPath: string][] = child === "copy" ? [] :
    memoryFile !== undefined
      ? [["memory", path.join(location.dir, memoryFile), `${relative}/${memoryFile}`]]
      : memoryDirFiles
          .toSorted()
          .map((name) => [name.replace(MODULE_FILE, ""), path.join(memoryDir, name), `${relative}/memory/${name}`]);
  const buildDir = path.join(root, ".teve", "build", location.name);
  const mounts = await discoverExtensions(location.dir);
  const entries = agentEntries(location.dir, relative, child);
  for (const mount of mounts) {
    const base = agentEntries(path.dirname(mount.declaration), relative, child, mount);
    const overrides = mount.overrides ? agentEntries(mount.overrides, relative, child, mount, true) : undefined;
    if (overrides) {
      mergeEntries(entries, { ...overrides, instructions: [] });
      mergeEntries(entries, base);
      entries.instructions.push(...overrides.instructions);
    } else {
      mergeEntries(entries, base);
    }
  }
  const {
    tools: toolFiles, channels: channelFiles, connections: connectionFiles, schedules: scheduleFiles,
    hooks: hookFiles, skills: skillFiles, instructions: instructionFiles, specialists,
  } = entries;
  if (child === "specialist" && (channelFiles.length > 0 || scheduleFiles.length > 0)) {
    throw new Error(`${relative}: subagents cannot define channels or schedules.`);
  }
  const definitions = [...toolFiles, ...channelFiles, ...connectionFiles, ...scheduleFiles, ...hookFiles];
  const prompts = [...instructionFiles, ...skillFiles];
  const remoteFiles = specialists.filter(({ file }) => statSync(file).isFile());
  const contributions = [...definitions, ...prompts, ...remoteFiles];
  const filesFor = (entries: AgentEntry[], mount?: ExtensionMount) =>
    entries.filter((entry) => entry.mount === mount && MODULE_FILE.test(entry.file)).map(({ file }) => file);
  const files = [
    path.join(location.dir, agentFile),
    ...filesFor(definitions),
    ...filesFor(remoteFiles),
    ...(sandboxFile ? [sandboxFile] : []),
    ...filesFor(prompts),
    ...memoryFiles.map(([, file]) => file),
  ];
  const modules: Map<string, ImportedModule> = parent?.mount
    ? (await importExtension(root, buildDir, parent.mount, files)).modules
    : await importModules(root, buildDir, files);
  const bundles = new Map<ExtensionMount, Awaited<ReturnType<typeof importExtension>>>();
  for (const mount of mounts) {
    bundles.set(mount, await importExtension(root, buildDir, mount, filesFor(contributions, mount)));
  }
  for (const entry of contributions) {
    if (MODULE_FILE.test(entry.file)) {
      entry.exported = (entry.mount ? bundles.get(entry.mount)!.modules : modules).get(entry.file)?.exports.default;
    }
  }
  const memory = new Map(
    memoryFiles.map(([slot, file, logicalPath]) => [slot, readMemory(logicalPath, slot, modules.get(file)?.exports.default)])
  );
  const hooks = hookFiles.map(({ slug, logicalPath, exported, override, mount }) => ({
    ...readHook(logicalPath, override ? `overrides/${slug}` : slug, exported),
    ...(mount && { extension: true as const }),
  })).toSorted((a, b) => a.slug.localeCompare(b.slug));
  if (mounts.length && new Set(hooks.map(({ slug }) => slug)).size !== hooks.length) {
    throw new Error(`${relative}: two hooks have the same name. Rename the local hook or its extension mount.`);
  }

  const exportedConfig = modules.get(path.join(location.dir, agentFile))?.exports.default;
  const dynamicSpecialist = child === "specialist" && isDynamic(exportedConfig) ? exportedConfig as Dynamic<unknown> : undefined;
  const config: AgentConfig | undefined = dynamicSpecialist ? { model: DYNAMIC_MODEL } : exportedConfig as AgentConfig | undefined;
  if (typeof config?.model !== "string" && !isDefinedModel(config?.model) && !isDynamic(config?.model)) {
    throw new Error(`${relative}/${agentFile} must default-export defineAgent({ model }).`);
  }
  if (child === "specialist" && specialists.length > 0) throw new Error(`${relative}: nested subagents are unsupported.`);
  if (child !== undefined || specialists.length > 0) requireNativeTasks(config.harness);
  const specialist = child === "specialist" && !dynamicSpecialist ? (() => {
    const description = config.description?.trim();
    if (!description) throw new Error(`${relative}/${agentFile}: a subagent needs a description.`);
    if (config.tool !== undefined && config.tool !== false) {
      throw new Error(`${relative}/${agentFile}: deferred subagents are unsupported. Use false to hide this tool.`);
    }
    return { description, exposed: config.tool !== false };
  })() : undefined;
  const authoredBudget = readSessionUsageLimit(config.limits, `${relative}/${agentFile}`);
  const budget = authoredBudget ?? inheritedBudget?.limit;
  const compaction = readCompaction(`${relative}/${agentFile}`, config);
  const { promptCache, providerOptions, experimentalCacheAwareWaits, keepWarm: configuredKeepWarm } =
    readModelOptions(`${relative}/${agentFile}`, config);
  const keepWarm = child === "copy" ? undefined : configuredKeepWarm;
  const structuredOutput = readStructuredOutput(`${relative}/${agentFile}`, config);
  const { approval, defaultTools, harness, dynamicDefinitions, prepareStep, stopWhen } = config;
  if (config.allowClientTools !== undefined && typeof config.allowClientTools !== "boolean") {
    throw new Error(`${relative}/${agentFile}: allowClientTools must be a boolean.`);
  }
  if (config.allowClientTools && harness === "claude-code") {
    throw new Error(`${relative}/${agentFile}: client tools require the native harness.`);
  }
  checkApprovalDefinition(approval, `${relative}/${agentFile}`, true);
  const approvalTimeoutMs = parseApprovalTimeout(config.approvalTimeout, `${relative}/${agentFile}: "approvalTimeout"`);
  if (approval !== undefined && harness === "claude-code") {
    throw new Error(`${relative}/${agentFile}: tool approval requires the native harness.`);
  }
  let approvalRevision: string | undefined;
  const bundledFiles = [...modules.values(), ...bundles.values()].map(({ file }) => file).sort();
  const approvalRevisionOf = () => approvalRevision ??= digest(JSON.stringify([
    bundledFiles, deploymentRevision(root, false),
    ...(parentPolicy === undefined ? [] : [parentPolicy.revision()]),
  ]));
  if (prepareStep !== undefined && typeof prepareStep !== "function") {
    throw new Error(`${relative}/${agentFile}: "prepareStep" must be a function.`);
  }
  if (stopWhen !== undefined && typeof stopWhen !== "function") {
    throw new Error(`${relative}/${agentFile}: "stopWhen" must be a function.`);
  }
  if (harness === "claude-code" && (prepareStep !== undefined || stopWhen !== undefined)) {
    throw new Error(`${relative}/${agentFile}: step callbacks require the native harness.`);
  }
  if (keepWarm !== undefined && prepareStep !== undefined) {
    throw new Error(`${relative}/${agentFile}: "prepareStep" cannot keep the prompt cache warm.`);
  }
  if (dynamicDefinitions !== undefined && dynamicDefinitions !== "turn" && dynamicDefinitions !== "step") {
    throw new Error(`${relative}/${agentFile}: "dynamicDefinitions" must be "turn" or "step".`);
  }
  if (dynamicDefinitions === "step" && (harness === "claude-code" || keepWarm !== undefined)) {
    throw new Error(`${relative}/${agentFile}: step cadence requires the native harness and cannot keep the prompt cache warm.`);
  }
  if (defaultTools !== undefined && typeof defaultTools !== "boolean") {
    throw new Error(`${relative}/${agentFile}: "defaultTools" must be a boolean.`);
  }
  if (harness !== undefined && harness !== "claude-code") {
    throw new Error(`${relative}/${agentFile}: \`harness\` must be "claude-code" when it is set.`);
  }

  const projects = instructionFiles.filter(({ mount, file, override, exported }) =>
    (mount?.specifier === "@nautilusengineering/teve/extensions/code" || mount?.specifier === "eve/extensions/code") &&
    !override && /^project\.m?[jt]s$/.test(path.basename(file)) && isDynamic(exported)
  );
  const project = projects[0];
  const instructionSources: (InstructionEntry | DynamicFile<InstructionsDefinition>)[] = instructionFiles
    .filter((entry) => !projects.includes(entry))
    .map(({ file, logicalPath, exported }) => {
      if (file.endsWith(".md")) {
        return { key: logicalPath, content: readFileSync(file, "utf8").trim(), role: "system", cache: true };
      }
      if (!isDynamic(exported)) return readInstructions(logicalPath, exported);
      return { file: logicalPath, slug: "", dynamic: exported } as DynamicFile<InstructionsDefinition>;
    });

  const staticSkills = skillFiles.flatMap(({ skill }) => skill ? [skill] : []);
  const dynamicSkills: DynamicFile<SkillDefinition>[] = [];
  for (const { slug, logicalPath, prefix, shadowed, exported, skill } of skillFiles) {
    if (skill) continue;
    if (isDynamic(exported)) {
      if (!NAME.test(slug)) throw new Error(`Skill name "${slug}" must be letters, digits, "_" or "-".`);
      dynamicSkills.push({ file: logicalPath, slug, prefix, shadowed, dynamic: exported } as DynamicFile<SkillDefinition>);
      continue;
    }
    if (staticSkills.some((skill) => skill.name === slug)) {
      throw new Error(`${logicalPath} has the name of another skill of the agent.`);
    }
    staticSkills.push(readSkill(logicalPath, slug, exported));
  }
  const staticConnections: ResolvedConnectionDefinition[] = [];
  const dynamicConnections: DynamicFile<Record<string, unknown>>[] = [];
  for (const { slug, logicalPath, prefix, shadowed, exported } of connectionFiles) {
    if (isDynamic(exported)) {
      if (!NAME.test(slug)) throw new Error(`Connection name "${slug}" must be letters, digits, "_" or "-".`);
      dynamicConnections.push({ file: logicalPath, slug, prefix, shadowed, dynamic: exported } as DynamicFile<Record<string, unknown>>);
      continue;
    }
    staticConnections.push(readConnection(logicalPath, slug, exported));
  }
  const validateConnections = (resolvedConnections: readonly ResolvedConnectionDefinition[]) => {
    const names = resolvedConnections.map((connection) => connection.connectionName);
    for (const mount of mounts) {
      if (names.includes(mount.name)) throw new Error(`${relative}: a connection already owns the "${mount.name}__" extension prefix.`);
    }
    if (mounts.length > 0) {
      assertStaticConnectionOwnership({
        connectionNames: names, subagentNames: specialists.map(({ slug }) => slug), toolNames: [],
      });
    }
    const protectedNames = resolvedConnections
      .filter((connection) => connection.approval || approval || parentPolicy)
      .map((connection) => connection.connectionName);
    if (harness === "claude-code" && protectedNames.length) {
      throw new Error(`${relative}: connection approval requires the native harness.`);
    }
    for (const [slot] of memory) {
      if (names.includes(slot)) {
        throw new Error(`${relative}: the memory slot "${slot}" has the name of a connection. Rename one of them.`);
      }
    }
    return protectedNames;
  };
  validateConnections(staticConnections);
  const schedules = readSchedules(
    location.name,
    scheduleFiles.map(({ file, logicalPath, slug, exported, prefix }) => ({
      logicalPath, slug, prefix,
      ...(file.endsWith(".md") ? { markdown: readFileSync(file, "utf8") } : { exported }),
    })),
    new Set(toolFiles.map(({ slug }) => slug))
  );
  const scheduleDeferred = new Map(
    await Promise.all(
      schedules.deferred.map(async ([name, definition]) => {
        const schema = toSchema(definition.inputSchema);
        const { $schema: _dialect, ...inputSchema } = (await schema.jsonSchema) as Record<string, unknown>;
        return [name, { definition, schema, inputSchema }] as const;
      })
    )
  );
  const channels = new Map(
    channelFiles.map(({ slug, logicalPath, exported }) => {
      const definition = channelDefinition(exported);
      if (definition === undefined) {
        throw new Error(
          `${logicalPath} must default-export a channel, such as the \`channel\` that chatSdkChannel() returns.`
        );
      }
      const subscriptions = definition.experimental?.subscriptions;
      if (subscriptions !== undefined && (!subscriptions ||
          !(Array.isArray(subscriptions.catalog) || typeof subscriptions.catalog === "function") ||
          typeof subscriptions.onEvent !== "function")) {
        throw new Error(`${logicalPath}: experimental.subscriptions requires catalog and onEvent.`);
      }
      return [slug, definition] as const;
    })
  );
  const sources = child === undefined ? subscriptionSources(channels) : [];
  const subscriptionTools = sources.length === 0 ? [] : builtInSubscriptionTools;
  const staticCatalog = catalogToolManifests({
    connections: staticConnections.length > 0,
    deferred: scheduleDeferred.size > 0,
    subscriptions: sources,
  });
  const staticConnectionNames = staticConnections.map((connection) => connection.connectionName);
  const readTool = (logicalPath: string, name: string, value: unknown, hasSkills: boolean) => {
    assertNotConnectionOwned({
      connectionNames: staticConnectionNames,
      name,
      remedy: "Rename the tool or the connection.",
      subject: `${logicalPath}: tool`,
    });
    if (staticCatalog.some((tool) => tool.name === name)) {
      throw new Error(`${logicalPath} has the name of a tool that teve adds for the agent's connections.`);
    }
    if (subscriptionTools.some(([taken]) => taken === name)) {
      throw new Error(`${logicalPath} has the name of a tool that teve adds for channel subscriptions.`);
    }
    if (schedules.tools.some(([taken]) => taken === name) || scheduleDeferred.has(name)) {
      throw new Error(`${logicalPath} has the name of a tool that teve adds for the agent's schedules.`);
    }
    if (value && typeof value === "object" && Reflect.get(value, Symbol.for("eve:workflow-tool-brand"))) {
      throw new Error(`${logicalPath}: use defineWorkflowTool from teve for durable tools.`);
    }
    const definition = value as AuthoredTool | undefined;
    if (!NAME.test(name)) throw new Error(`Tool name "${name}" must be letters, digits, "_" or "-".`);
    if (name === SKILL_TOOL && hasSkills) {
      throw new Error(`${logicalPath} has the name of the built-in ${SKILL_TOOL} tool.`);
    }
    if (
      typeof definition?.description !== "string" ||
      !definition.inputSchema
    ) {
      throw new Error(`${logicalPath} must default-export defineTool({ description, inputSchema, execute }).`);
    }
    if (definition.execute !== undefined && typeof definition.execute !== "function") {
      throw new Error(`${logicalPath}: execute must be a function.`);
    }
    if (definition.deferred !== undefined && typeof definition.deferred !== "boolean") {
      throw new Error(`${logicalPath}: "deferred" must be a boolean.`);
    }
    if (definition.execute === undefined) {
      if (harness === "claude-code") throw new Error(`${logicalPath}: client tools require the native harness.`);
      if (!definition.outputSchema) throw new Error(`${logicalPath}: a client tool requires outputSchema.`);
      if (definition.deferred === true) {
        throw new Error(`${logicalPath}: client tools cannot set "deferred".`);
      }
      if (workflowToolKind(definition) || definition.toModelOutput !== undefined ||
          definition.timeout !== undefined || definition.retries !== undefined) {
        throw new Error(`${logicalPath}: client tools cannot configure an executor or result projection.`);
      }
    }
    if (definition.deferred === true) {
      if (workflowToolKind(definition) || (isAuthoredWorkflowTool(definition) && harness === "claude-code")) {
        throw new Error(`${logicalPath}: only authored workflow tools on the native harness can set "deferred".`);
      }
      if (programOptions(definition) !== undefined) {
        throw new Error(`${logicalPath}: workflow() tools cannot set "deferred".`);
      }
      if (requiresSandbox(definition)) {
        throw new Error(`${logicalPath}: deferred tools cannot use a sandbox.`);
      }
    }
    checkApprovalDefinition(definition.approval, logicalPath);
    if (definition.approval !== undefined && (harness === "claude-code" || workflowToolKind(definition))) {
      throw new Error(`${logicalPath}: tool approval requires a tool that executes on the native harness.`);
    }
    if (definition.toModelOutput !== undefined && typeof definition.toModelOutput !== "function") {
      throw new Error(`${logicalPath}: "toModelOutput" must be a function.`);
    }
    checkEndsTurn(definition, logicalPath, harness);
    if (programOptions(definition) !== undefined && harness === "claude-code") {
      throw new Error(`${logicalPath}: workflow() requires the native harness.`);
    }
    if (definition.toModelOutput && workflowToolKind(definition)) {
      throw new Error(`${logicalPath}: a tool that runs in the workflow cannot set "toModelOutput".`);
    }
    return [name, definition, logicalPath] as const;
  };
  const dynamicTools: DynamicFile<AuthoredTool>[] = [];
  const sourcesByPath = new Map(toolFiles.map((entry) => [entry.logicalPath, entry]));
  const hashToolSource = (file: string) => createHash("sha256").update(readFileSync(file)).digest("hex");
  const sourceDigests = dynamicDefinitions !== undefined || prepareStep !== undefined || stopWhen !== undefined
    ? new Map(toolFiles.map(({ logicalPath, file }) => [logicalPath, hashToolSource(file)])) : undefined;
  const toolSourceDigest = (source: string) => {
    const entry = sourcesByPath.get(source);
    if (!entry) return undefined;
    return sourceDigests?.get(source) ?? hashToolSource(entry.file);
  };
  const dynamicCopy = child === "specialist" ? undefined : toolFiles.find(({ slug, exported, prefix }) =>
    slug === "agent" && prefix === "" && isDynamic(exported));
  if (dynamicCopy && dynamicDefinitions === undefined) {
    throw new Error(`${dynamicCopy.logicalPath}: a dynamic agent tool requires "dynamicDefinitions".`);
  }
  const disabled = new Set<string>();
  let explicitSearch: WebSearchToolDefinition | undefined;
  let rootCopyDescription: string | undefined;
  let rootCopyModels: Pick<TaskTarget, "models" | "openModels"> = {};
  let copyResolver: AgentToolModelResolver | undefined;
  const selections = new Map<string, DynamicModelSelection>();
  const copyModels = (definition: AuthoredTool, logicalPath: string, record: boolean): Pick<TaskTarget, "models" | "openModels"> => {
    const configured = agentModels(definition);
    if (configured === undefined) return {};
    if (configured === "*") return { openModels: "any" };
    if (typeof configured === "function") {
      if (record) throw new Error(`${logicalPath}: export an open model resolver directly or return a model list from defineDynamic().`);
      copyResolver = configured;
      return { openModels: "resolver" };
    }
    return { models: configured.map(({ key, description, selection }) => {
      const validated = readSelection(selection, `${logicalPath} model "${key}"`, harness);
      if (typeof validated.model !== "string") throw new Error("A delegated model choice must name a model ID.");
      assertJsonBudget(validated, 8 * 1024, "A delegated model selection");
      if (!record) selections.set(key, validated);
      return { key, description, revision: digest(canonicalJson(validated)), selection: validated };
    }) };
  };
  const childCanUse = (definition: AuthoredTool) =>
    child === undefined || (definition.execute !== undefined && workflowToolKind(definition) !== "agent" && programOptions(definition) === undefined && definition.availableInSubagents !== false);
  const authored = toolFiles.flatMap(({ slug: name, logicalPath, exported, prefix, shadowed }) => {
    if (isDisabledTool(exported)) {
      disabled.add(name);
      return [];
    }
    if (isWebSearchToolDefinition(exported)) {
      if (name !== WEB_SEARCH_TOOL_NAME) {
        throw new Error(`${logicalPath}: webSearch() must be exported from a web_search tool file.`);
      }
      if (harness === "claude-code") {
        throw new Error(`${logicalPath}: provider-managed web_search is unavailable on the Claude Code harness.`);
      }
      if (!WEB_SEARCH_PROVIDERS.includes(exported.provider) ||
        (exported.fallback !== undefined &&
          (exported.provider !== "native" || !WEB_SEARCH_FALLBACK_PROVIDERS.includes(exported.fallback)))) {
        throw new Error(`${logicalPath}: invalid webSearch() provider or fallback.`);
      }
      explicitSearch = exported;
      return [];
    }
    if (!isDynamic(exported)) {
      const entry = readTool(logicalPath, name, exported, staticSkills.length > 0);
      if (workflowToolKind(entry[1]) === "agent") {
        if (child === "specialist") return [];
        rootCopyModels = copyModels(entry[1], logicalPath, false);
        if (child !== undefined) return [];
        if (name !== "agent") throw new Error(`${logicalPath}: the root copy must use the agent tool name.`);
        requireNativeTasks(harness);
        rootCopyDescription = entry[1].description;
        return [];
      }
      return childCanUse(entry[1]) ? [entry] : [];
    }
    if (!NAME.test(name)) throw new Error(`Tool name "${name}" must be letters, digits, "_" or "-".`);
    if (child === undefined || logicalPath !== dynamicCopy?.logicalPath) {
      dynamicTools.push({ file: logicalPath, slug: name, prefix, shadowed, dynamic: exported } as DynamicFile<AuthoredTool>);
    }
    return [];
  });

  const childBudget = budget === undefined ? undefined : { limit: budget, revision: inheritedBudget?.revision ?? approvalRevisionOf };
  const inheritedPolicy = approval === undefined ? undefined : { approval, revision: approvalRevisionOf };
  const children = new Map<string, LoadedAgent>();
  const targets: TaskTarget[] = [];
  const conditional: ConditionalAgent[] = [];
  const httpAgents = new Map<string, RemoteAgentDefinition>();
  const copyAgent = internalAgentName(location.name, "agent");
  const hasDynamicCopy = child === undefined && Boolean(dynamicCopy);
  if (rootCopyDescription !== undefined || hasDynamicCopy) {
    children.set(copyAgent, await loadAgent(root, { ...location, name: copyAgent }, log, "copy"));
    if (rootCopyDescription !== undefined) {
      targets.push({ name: "agent", description: rootCopyDescription, agent: copyAgent, exposed: true, ...rootCopyModels });
    }
  }
  for (const specialistEntry of specialists) {
    const { slug: target, file } = specialistEntry;
    if (!NAME.test(target)) throw new Error(`${relative}: invalid subagent name "${target}".`);
    const nested = { name: internalAgentName(location.name, target), dir: file };
    if (remoteFiles.includes(specialistEntry)) {
      const { exported, logicalPath } = specialistEntry;
      if (!isDynamic(exported) && exported && typeof exported === "object" && "url" in exported) {
        const definition = readHttpAgent(exported, logicalPath);
        if (disabled.has(target)) continue;
        requireNativeTasks(harness);
        if (definition.tool !== false && toolFiles.some(({ slug }) => slug === target)) {
          throw new Error(`${logicalPath}: a tool file already has this name.`);
        }
        httpAgents.set(nested.name, definition);
        targets.push({ name: target, agent: nested.name, description: definition.description.trim(),
          exposed: definition.tool !== false, remoteHttp: true });
        continue;
      }
      const definition = isDynamic(exported) ? exported as Dynamic<unknown> : readQueueAgent(exported, logicalPath);
      if (disabled.has(target)) continue;
      conditional.push({ name: target, agent: nested.name, file: logicalPath, remote: true, definition });
      continue;
    }
    const loaded = await loadAgent(root, nested, log, "specialist", inheritedPolicy, specialistEntry, childBudget);
    if (disabled.has(target)) continue;
    children.set(nested.name, loaded);
    if (loaded.dynamicSpecialist) {
      conditional.push({ name: target, agent: nested.name, file: specialistEntry.logicalPath, definition: loaded.dynamicSpecialist });
      bundledFiles.push(loaded.approvalRevision());
      continue;
    }
    const visibility = loaded.specialist!;
    if (visibility.exposed) {
      readTool(`${relative}/subagents/${target}`, target, rootAgentTool, staticSkills.length > 0);
      if (toolFiles.some(({ slug }) => slug === target)) {
        throw new Error(`${relative}/subagents/${target}: a tool file already has this name.`);
      }
    }
    targets.push({ name: target, agent: nested.name, ...visibility });
  }
  const hasProgram = authored.some(([, definition]) => programOptions(definition) !== undefined);
  if (hasProgram) readProgramSigningKeys();
  const staticTargets = targets;
  const hasConditional = conditional.length > 0;
  const cadence = dynamicDefinitions ?? (hasConditional ? "step" : undefined);
  if (hasConditional && cadence === "step" && keepWarm !== undefined) {
    throw new Error(`${relative}: dynamic subagents at step cadence cannot keep the prompt cache warm.`);
  }
  const hasTaskControls = hasProgram || hasDynamicCopy || hasConditional || staticTargets.some(({ exposed }) => exposed);
  if (hasTaskControls) {
    for (const name of [TASK_WAIT, TASK_CANCEL]) {
      readTool(relative, name, rootAgentTool, staticSkills.length > 0);
      if (toolFiles.some(({ slug }) => slug === name)) {
        throw new Error(`${relative}: "${name}" is reserved for managed tasks.`);
      }
    }
  }

  const sandboxDir = path.join(location.dir, "sandbox");
  let sandbox: AgentSandbox | undefined;
  const getSandbox = (): AgentSandbox =>
    sandbox ??= new AgentSandbox({
      root,
      agent: location.name,
      sandboxDir,
      definition: sandboxFile
        ? readSandboxDefinition(root, sandboxFile, modules.get(sandboxFile))
        : defaultSandboxDefinition(path.relative(root, sandboxDir)),
      resources: buildSandboxResources({
        buildDir,
        workspaceDir: path.join(sandboxDir, "workspace"),
        skillDirs: staticSkills.flatMap((skill) => (skill.dir ? [{ name: skill.name, dir: skill.dir }] : [])),
      }),
      log,
    });
  const configuredSandbox =
    sandboxFile !== undefined || defaultTools === true || authored.some(([, definition]) => requiresSandbox(definition))
      ? getSandbox()
      : undefined;

  if (project && !configuredSandbox) {
    throw new Error(`${relative}: the code extension needs a sandbox. Add sandbox.ts or set defaultTools: true on the agent.`);
  }

  const provenance = deploymentRevision(root, false);
  const authRevision = digest(JSON.stringify([bundledFiles, provenance]));
  const policyDigest = approval === undefined && parentPolicy === undefined ? undefined : digest(JSON.stringify([
    modules.get(path.join(location.dir, agentFile))?.file,
    ...(parentPolicy === undefined ? [] : [parentPolicy.revision()]),
    ...provenance.slice(1),
  ]));
  const toolBundleDigest = (source: string) => {
    const entry = sourcesByPath.get(source);
    if (!entry) return undefined;
    const file = entry.mount ? bundles.get(entry.mount)?.file : modules.get(entry.file)?.file;
    return file === undefined ? undefined : digest(JSON.stringify([file, ...provenance.slice(1)]));
  };

  const assemble = async (parts: {
    model: string | DefinedModel;
    experimentalCacheAwareWaits?: boolean;
    instructions: InstructionEntry[];
    skills: Skill[];
    connections: ResolvedConnectionDefinition[];
    tools: (readonly [string, AuthoredTool, string])[];
    targets?: TaskTarget[];
    remoteAgents?: Map<string, QueueAgentDefinition>;
    restoreSandbox?: boolean;
    copyTarget?: TaskTarget;
    check?: <T>(fn: () => T) => T;
  }): Promise<LoadedAgent> => {
    const { skills, connections, targets = staticTargets } = parts;
    const taskTargets = parts.copyTarget === undefined ? targets : [parts.copyTarget, ...targets];
    const check = parts.check ?? (<T>(fn: () => T) => fn());
    const credentialedModel = typeof parts.model === "string" ? undefined : parts.model;
    if (credentialedModel !== undefined && harness !== undefined) {
      throw new Error("A credentialed model requires the native harness.");
    }
    const protectedConnections = check(() => validateConnections(connections));
    const resolvedConnectionNames = connections.map((connection) => connection.connectionName);
    if (resolvedConnectionNames.length > 0) {
      check(() => {
        for (const [name, , source] of parts.tools) {
          assertNotConnectionOwned({
            connectionNames: resolvedConnectionNames,
            name,
            remedy: "Rename the tool or the connection.",
            subject: `${source}: tool`,
          });
        }
      });
    }
    const immediateTools = parts.tools.filter(([, definition]) => definition.deferred !== true);
    const authoredDeferred = parts.tools.filter((entry): entry is readonly [string, ToolDefinition | WorkflowToolDefinition, string] =>
      entry[1].deferred === true && entry[1].execute !== undefined
    );
    const compiledDeferred = await Promise.all(
      authoredDeferred.map(async ([name, definition, source]) => {
        const schema = toSchema(definition.inputSchema);
        const { $schema: _dialect, ...inputSchema } = (await schema.jsonSchema) as Record<string, unknown>;
        return { name, definition, schema, inputSchema, source };
      })
    );
    const deferred = new Map<string, DeferredTool>(scheduleDeferred);
    const deferredScheduleTargets = [...scheduleDeferred.keys()].map((name) => ({
      name,
      ...(resolvedConnectionNames.some((connection) => name === connection || name.startsWith(connectionToolName(connection, "")))
        && { ambiguous: true as const }),
    }));
    const deferredTargets: DeferredTarget[] = [];
    for (const { name, definition, schema, inputSchema, source } of compiledDeferred) {
      deferred.set(name, { definition, schema, inputSchema, source });
      const endsTurn = endsTurnMode(definition, child === undefined);
      if (harness !== "claude-code") deferredTargets.push({
        name, source, timeout: definition.timeout ?? "5 minutes", retries: definition.retries ?? 0,
        ...(isAuthoredWorkflowTool(definition) && { authoredWorkflow: true }),
        ...(endsTurn && { endsTurn }),
        ...(definition.approval !== undefined && { approval: true }),
        ...activityLabelOf(definition),
        ...(definition.toModelOutput && { outputMode: "views-v1" }),
        ...(definition.readOnly === true && { readOnly: true }),
      });
    }
    const catalog = catalogToolManifests({ connections: connections.length > 0, deferred: deferred.size > 0, subscriptions: sources });
    for (const tool of catalog) {
      if (immediateTools.some(([name]) => name === tool.name) || deferred.has(tool.name)) {
        throw new Error(`${relative}: tool "${tool.name}" has the name of a catalog tool that teve adds.`);
      }
    }
    const sandbox = configuredSandbox ?? (parts.restoreSandbox || immediateTools.some(([, tool]) => requiresSandbox(tool)) ? getSandbox() : undefined);
    const taken = new Set(immediateTools.map(([name]) => name));
    for (const name of deferred.keys()) taken.add(name);
    for (const { name, exposed } of targets) if (exposed) taken.add(name);
    if (defaultTools === true) {
      for (const [name] of schedules.tools) taken.add(name);
    }
    const search = disabled.has(WEB_SEARCH_TOOL_NAME) || taken.has(WEB_SEARCH_TOOL_NAME)
      ? undefined
      : explicitSearch ?? (defaultTools === true && harness !== "claude-code" ? defaultWebSearch : undefined);
    const builtin = [
      ...(skills.length > 0 ? [[SKILL_TOOL, skillTool(skills, sandbox !== undefined)] as const] : []),
      ...(sandbox && defaultTools !== false ? SANDBOX_TOOLS.filter(([name]) => !taken.has(name)) : []),
      ...(defaultTools === true && !taken.has("web_fetch") ? [["web_fetch", webFetch] as const] : []),
    ].filter(([name]) => !disabled.has(name));
    const tools = new Map(
      [
        ...immediateTools.map(([name, definition, source]) => [name, definition, isEveTool(definition), source] as const),
        ...schedules.tools.map(([name, definition]) => [name, definition, false, `schedule:${name}`] as const),
        ...subscriptionTools.map(([name, definition]) => [name, definition, false, subscriptionToolSource(name)] as const),
        ...builtin.map(([name, definition]) => [name, definition, true, `builtin:${name}`] as const),
      ]
        .toSorted(([a], [b]) => a.localeCompare(b))
        .map(
          ([name, definition, isBuiltin, source]) =>
            [name, { definition, schema: toSchema(definition.inputSchema), builtin: isBuiltin, source }] as const
        )
    );

    const deferredGroups = new Map(schedules.deferredSets.map((group) => [group.prefix, group]));
    let unprefixedDeferred = 0;
    for (const [name] of authoredDeferred) {
      const separator = name.indexOf("__");
      if (separator > 0) {
        const prefix = name.slice(0, separator + 2);
        if (!deferredGroups.has(prefix)) deferredGroups.set(prefix, { prefix });
      } else {
        unprefixedDeferred += 1;
      }
    }

    const skillIndex =
      skills.length === 0 || disabled.has(SKILL_TOOL)
        ? ""
        : [
            "\n\n## Skills\n",
            `Before a task that one of these skills covers, call \`${SKILL_TOOL}\` with its name and follow what it returns.\n`,
            ...skills.map((skill) => `- ${skill.name}: ${skill.description}`),
          ].join("\n");

    const indexes =
      skillIndex +
      connectionIndex(connections) +
      deferredToolIndex([...deferredGroups.values()], unprefixedDeferred) +
      subscriptionIndex(sources);
    const systemEntries = parts.instructions.filter((entry) => entry.role === "system" && entry.content !== "");
    const userInstructions = parts.instructions
      .filter((entry) => entry.role === "user" && entry.content !== "")
      .map(({ key, content }) => ({ key, content }));
    const hasUncachedSystem = systemEntries.some((entry) => !entry.cache);
    const cachedPrefix = systemEntries.filter((entry) => entry.cache).map((entry) => entry.content).join("\n\n");
    const cachedBase = cachedPrefix === "" ? indexes.trimStart() : cachedPrefix + indexes;
    const uncachedTail = systemEntries.filter((entry) => !entry.cache).map((entry) => entry.content);
    const systemBlocks = hasUncachedSystem ? [cachedBase, ...uncachedTail] : undefined;
    const instructionsText = systemBlocks !== undefined
      ? systemBlocks.filter((text) => text !== "").join("\n\n")
      : systemEntries.map((entry) => entry.content).join("\n\n") + indexes;

    return {
      skills,
      tools,
      authRevision,
      ...(credentialedModel !== undefined && { credentialedModel }),
      toolSourceDigest,
      toolBundleDigest,
      ...(policyDigest !== undefined && { approvalPolicyDigest: policyDigest }),
      sandbox,
      approval,
      ...(parentPolicy && { rootApproval: parentPolicy.approval }),
      approvalRevision: approvalRevisionOf,
      ...(budget !== undefined && { sessionUsageLimit: budget }),
      ...(configuredSandbox === undefined && dynamicTools.length > 0 && { dynamicToolSandbox: getSandbox }),
      channels,
      connections,
      ...(dynamicConnections.length > 0 && {
        dynamicConnectionSources: dynamicConnections.map(({ file }) => file),
      }),
      schedules: schedules.collections,
      fixedSchedules: schedules.fixed,
      deferred,
      memory,
      hooks,
      ...(configuredSandbox && project && { projectInstructions: project.exported as ProjectInstructions }),
      ...(promptCache !== undefined && { promptCache }),
      ...(keepWarm !== undefined && { keepWarm }),
      ...(children.size > 0 && { children }),
      ...(specialist !== undefined && { specialist }),
      ...(dynamicSpecialist && { dynamicSpecialist }),
      ...(parts.remoteAgents?.size && { remoteAgents: parts.remoteAgents }),
      ...(httpAgents.size > 0 && { httpAgents }),
      manifest: {
        name: location.name,
        ...(child === undefined && config.allowClientTools && { allowClientTools: true as const }),
        ...((approval !== undefined || parentPolicy !== undefined) && { approval: true as const }),
        ...(approvalTimeoutMs !== undefined && { approvalTimeoutMs }),
        ...((approval !== undefined || parentPolicy !== undefined) && connections.length > 0 && {
          approvalExemptSignIns: connections.map(({ connectionName }) => connectionName),
        }),
        ...((hasProgram || taskTargets.length > 0 || hasDynamicCopy || hasConditional) && {
          tasks: {
            version: 1 as const,
            targets: taskTargets,
            ...(hasConditional && { dynamic: true as const }),
            ...(hasDynamicCopy && { dynamicModels: true as const }),
          },
        }),
        model: typeof parts.model === "string" ? parts.model : parts.model.id,
        ...(credentialedModel !== undefined && {
          modelCredential: { name: modelSignInName(credentialedModel), revision: authRevision },
        }),
        instructions: instructionsText,
        ...(systemBlocks !== undefined && { systemBlocks }),
        ...(userInstructions.length > 0 && { userInstructions }),
        maxSteps: config.maxSteps ?? 20,
        sessionTimeout: config.sessionTimeout ?? "30 days",
        ...(budget !== undefined && { sessionUsage: budget === false ? false : {
          revision: authoredBudget === undefined && inheritedBudget !== undefined ? inheritedBudget.revision() : approvalRevisionOf(),
          onExceed: budget.onExceed ?? "ask",
        } }),
        ...(config.eventHistoryBytes !== undefined &&
          config.eventHistoryBytes > 0 && { eventHistoryBytes: config.eventHistoryBytes }),
        tools: [
          ...taskTools({ version: 1, targets: taskTargets }, hasProgram || hasConditional),
          // A call can wait for the connection for five minutes, and it runs once: a retry could repeat what the first attempt did.
          ...catalog.map((tool) => ({
            ...tool,
            ...(tool.name === CALL_TOOL_NAME && protectedConnections.length > 0 && {
              protectedConnections, approval: true as const,
            }),
            ...(tool.name === CALL_TOOL_NAME && harness !== "claude-code" && deferredScheduleTargets.length > 0 && {
              deferredScheduleTargets,
            }),
            ...(tool.name === CALL_TOOL_NAME && deferredTargets.length > 0 && {
              deferredTargets,
              ...(deferredTargets.some((target) => target.approval) && { approval: true as const }),
            }),
            timeout: CALL_TIMEOUT_MS + 60_000,
            retries: 0,
            connection: true,
          })),
          ...(search === undefined ? [] : [{
            name: WEB_SEARCH_TOOL_NAME,
            description: WEB_SEARCH_TOOL_DESCRIPTION,
            inputSchema: { type: "object" },
            timeout: "5 minutes" as const,
            retries: 0,
            providerTool: {
              provider: search.provider,
              ...(search.fallback !== undefined && { fallback: search.fallback }),
            },
          }]),
          ...(await Promise.all(
            [...tools].map(async ([name, tool]) => {
              const schema = await tool.schema.jsonSchema;
              const workflow = workflowToolKind(tool.definition);
              if (tool.definition.execute === undefined) {
                const label = tool.source ?? name;
                const outputSchema = await toSchema(tool.definition.outputSchema).jsonSchema;
                return {
                  name, description: tool.definition.description,
                  inputSchema: authoredClientSchema(schema, `${label} inputSchema`),
                  clientOutputSchema: authoredClientSchema(outputSchema, `${label} outputSchema`),
                  timeout: "15 minutes" as const, retries: 0, outputMode: "views-v1" as const,
                  ...(tool.definition.approval !== undefined && { approval: true as const }),
                };
              }
              const { $schema: _dialect, ...inputSchema } = schema as Record<string, unknown>;
              const program = programOptions(tool.definition);
              const endsTurn = endsTurnMode(tool.definition, child === undefined);
              return {
                name,
                description: endsTurnDescription(tool.definition.description, endsTurn === true),
                inputSchema,
                timeout: tool.definition.timeout ?? "5 minutes",
                retries: tool.definition.retries ?? 0,
                ...(tool.source === subscriptionToolSource(name) && { subscription: true as const }),
                ...(workflow ? { workflow } : {}),
                ...(isAuthoredWorkflowTool(tool.definition) && { authoredWorkflow: true as const }),
                ...(name === "bash" && tool.builtin && { builtinBash: true as const }),
                ...(tool.definition.approval !== undefined && { approval: true as const }),
                ...(program !== undefined && { program }),
                ...(isTaskRead(tool.definition) && { taskRead: true as const }),
                ...(tool.definition.readOnly === true && { readOnly: true as const }),
                ...(endsTurn && { endsTurn }),
                ...activityLabelOf(tool.definition),
                ...(tool.definition.toModelOutput && { outputMode: "views-v1" as const }),
              };
            })
          )),
        ],
        ...(sandbox ? { sandbox: true } : {}),
        ...(compaction !== undefined ? { compaction } : {}),
        ...(harness !== undefined ? { harness } : {}),
        ...(providerOptions !== undefined && { providerOptions }),
        ...((parts.experimentalCacheAwareWaits ?? experimentalCacheAwareWaits) && { experimentalCacheAwareWaits: true }),
        ...(dynamicDefinitions !== undefined && compaction?.model !== undefined && providerOptions !== undefined && {
          summaryProviderOptions: providerOptions,
        }),
        ...(structuredOutput !== undefined && { structuredOutput }),
        ...(memory.size > 0 && {
          memory: [...memory].map(([slot, definition]) => memorySlotManifest(slot, definition)),
        }),
        ...((hooks.length > 0 || (configuredSandbox && project)) && {
          hooks: {
            slugs: hooks.map(({ slug }) => slug),
            ...(configuredSandbox && (hooks.some((hook) => hook.extension) || project) && { sandbox: true as const }),
            ...(configuredSandbox && project && { project: project.logicalPath }),
            events: [...new Set(hooks.flatMap(({ definition }) => Object.keys(definition.events) as HookEventKey[]))],
          },
        }),
      },
    };
  };

  const isStaticInstruction = (source: InstructionEntry | DynamicFile<InstructionsDefinition>): source is InstructionEntry =>
    !("dynamic" in source);
  const { model } = config;
  const delegatedSelection = async (delegated: NonNullable<ChildBinding["model"]>, turn: DynamicTurn) => {
    if (child !== "copy") throw new Error("The delegated model is no longer available.");
    if (typeof delegated === "object" && "open" in delegated) {
      const { selection, resolver } = delegated;
      if (!resolver || selection === undefined) return selection;
      if (copyResolver === undefined) throw new Error("The delegated model resolver is no longer available.");
      const result = await copyResolver({
        model: typeof selection.model === "string" ? selection.model : selection.model.id,
        reasoning: selection.reasoning ?? "provider-default",
        ...(selection.modelContextWindowTokens !== undefined && { modelContextWindowTokens: selection.modelContextWindowTokens }),
      }, { ...turn.context, memo: turn.memo(`${relative}/tools/agent`) });
      if (typeof result === "string") return { ...selection, model: result };
      if (result == null) return selection;
      return {
        ...selection,
        ...result,
        reasoning: result.reasoning ?? selection.reasoning ?? "provider-default",
        ...(result.modelContextWindowTokens === undefined && selection.modelContextWindowTokens !== undefined && {
          modelContextWindowTokens: selection.modelContextWindowTokens,
        }),
      };
    }
    if (typeof delegated === "object" && delegated.selection !== undefined) return delegated.selection;
    if (typeof delegated === "string" && (rootCopyModels.models || dynamicCopy)) return delegated;
    const option = typeof delegated === "object" && rootCopyModels.models?.find(({ key }) => key === delegated.key);
    if (typeof delegated !== "object" || !option || option.revision !== delegated.revision) throw new Error("The delegated model changed. Start a new task.");
    return selections.get(option.key)!;
  };
  const dynamicInstructions = instructionSources.some((source) => !isStaticInstruction(source));
  const hasDynamic =
    dynamicSpecialist !== undefined || hasConditional ||
    isDynamic(model) ||
    dynamicInstructions ||
    dynamicSkills.length > 0 ||
    dynamicConnections.length > 0 ||
    dynamicTools.length > 0;
  if (hasDynamic && cadence === undefined && (prepareStep !== undefined || stopWhen !== undefined)) {
    throw new Error(`${relative}/${agentFile}: step callbacks on a dynamic agent require explicit "dynamicDefinitions".`);
  }
  const childResolver = child === "copy" && copyResolver !== undefined;
  const dynamic = cadence === undefined && prepareStep === undefined && stopWhen === undefined && !childResolver ? undefined : {
    cadence: childResolver ? "step" as const : cadence ?? "turn" as const,
    ...(prepareStep !== undefined && { prepare: true }),
    ...(stopWhen !== undefined && { stop: true }),
    ...((childResolver || (cadence === "step" && hasDynamic)) && { perStep: true }),
    revision: digest(JSON.stringify([
      ...bundledFiles,
      instructionSources.filter(isStaticInstruction),
      staticSkills.map(({ name, description, content }) => [name, description, content]),
      deploymentRevision(root),
      ...(parentPolicy === undefined ? [] : [parentPolicy.revision()]),
    ])),
  };
  const fixed = await assemble({
    model: isDynamic(model) ? DYNAMIC_MODEL : model,
    instructions: instructionSources.filter(isStaticInstruction),
    skills: staticSkills,
    connections: staticConnections,
    tools: authored,
  });
  if (!hasDynamic && !(child === "copy" && (dynamicCopy || rootCopyModels.models || rootCopyModels.openModels))) {
    return { ...fixed, dynamic, prepareStep, stopWhen };
  }

  return {
    ...fixed,
    ...(dynamicTools.length > 0 && { hasDynamicTools: true as const }),
    dynamic,
    prepareStep,
    stopWhen,
    async resolve(turn, delegated) {
      const agentPath = `${relative}/${agentFile}`;
      const { restore } = turn;
      const choose = async () => {
        if (dynamicSpecialist) {
          if (!turn.specialistModel) throw new DynamicDefinitionError("This subagent needs a model selected by its parent.");
          return turn.specialistModel;
        }
        if (!isDynamic(model)) return model;
        const context = { ...turn.context, memo: turn.memo(agentPath) };
        if (turn.optedIn) Object.defineProperty(context, "model", { get() {
          throw new DynamicDefinitionError("ctx.model is available only after the model has been selected.");
        } });
        return await model.resolve(context);
      };
      const override = restore === undefined && delegated !== undefined ? await delegatedSelection(delegated, turn) : undefined;
      const chosen = restore?.model ?? override ?? await choose();
      const validate = <T>(check: () => T) => checkDynamicDefinition(turn.optedIn, check);
      const selection = validate(() => readSelection(chosen, agentPath, harness));
      if (restore === undefined && typeof delegated === "object" && "open" in delegated &&
          delegated.selection === undefined && delegated.reasoning !== undefined) {
        selection.reasoning = delegated.reasoning;
      }
      const context = (file: string): DynamicContext => ({
        ...turn.context,
        model: { id: typeof selection.model === "string" ? selection.model : selection.model.id },
        memo: turn.memo(hasDynamicCopy && file === dynamicCopy?.logicalPath
          ? canonicalJson([file, taskOwner(turn.context.session.auth.current)]) : file),
      });

      const restoreCatalog =
        restore === undefined ||
        restore.source === `connection:${SEARCH_TOOL_NAME}` ||
        restore.source === `connection:${CALL_TOOL_NAME}` ||
        restore.source.startsWith("connection:");
      const settled = await Promise.allSettled([
        Promise.all(
          (restore === undefined ? instructionSources : []).map(async (source) => {
            if (isStaticInstruction(source)) return source;
            const result = await source.dynamic.resolve(context(source.file));
            return result === null || result === undefined
              ? { key: source.file, content: "", role: "system" as const, cache: true }
              : validate(() => readInstructions(source.file, result));
          })
        ),
        Promise.all(
          (restore === undefined || restore.source === `builtin:${SKILL_TOOL}` ? dynamicSkills : []).map(async (source) => {
            const result = await source.dynamic.resolve(context(source.file));
            return validate(() => dynamicEntries(source, result, isSkillDefinition).map(
              ([name, definition]) => readSkill(source.file, name, definition)
            ));
          })
        ),
        Promise.all(
          (restoreCatalog ? dynamicConnections : []).map(async (source) => {
            const result = await source.dynamic.resolve(context(source.file));
            return validate(() => dynamicEntries(source, result, isConnectionDefinition).map(
              ([name, definition]) => readConnection(source.file, name, definition)
            ));
          })
        ),
        Promise.all(
          dynamicTools.filter((source) =>
            restore === undefined ||
            source.file === restore.source ||
            restore.source === `connection:${SEARCH_TOOL_NAME}` ||
            restore.source === `connection:${CALL_TOOL_NAME}`
          ).map(async (source) => {
            const result = await source.dynamic.resolve(context(source.file));
            return { source, entries: validate(() => dynamicEntries(source, result, isToolDefinition)) };
          })
        ),
      ]);
      for (const item of settled) {
        if (item.status === "rejected") throw item.reason;
      }
      const instructions = (settled[0] as PromiseFulfilledResult<InstructionEntry[]>).value;
      const skillResults = (settled[1] as PromiseFulfilledResult<Skill[][]>).value;
      const connectionResults = (settled[2] as PromiseFulfilledResult<ResolvedConnectionDefinition[][]>).value;
      const toolResults = (settled[3] as PromiseFulfilledResult<{ source: DynamicFile<AuthoredTool>; entries: [string, AuthoredTool][] }[]>).value;

      const connections = [...staticConnections];
      const dynamicConnectionNames = new Set<string>();
      for (const connection of connectionResults.flat()) {
        if (dynamicConnectionNames.has(connection.connectionName)) {
          validate(() => {
            throw new Error(`${agentPath}: two dynamic connections are named "${connection.connectionName}".`);
          });
        }
        dynamicConnectionNames.add(connection.connectionName);
        const index = connections.findIndex((candidate) => candidate.connectionName === connection.connectionName);
        if (index >= 0) connections[index] = connection;
        else connections.push(connection);
      }

      const skills = [...staticSkills];
      const dynamicNames = new Set<string>();
      for (const skill of skillResults.flat()) {
        if (dynamicNames.has(skill.name)) {
          turn.log(`${agentPath}: two dynamic skills are named "${skill.name}". teve keeps the first.`);
          continue;
        }
        dynamicNames.add(skill.name);
        const index = skills.findIndex((candidate) => candidate.name === skill.name);
        if (index >= 0) skills[index] = skill;
        else skills.push(skill);
      }

      const targets = [...staticTargets];
      const remoteAgents = new Map<string, QueueAgentDefinition>();
      const restoreProgram = restore && authored.some(([, tool, file]) => file === restore.source && programOptions(tool) !== undefined);
      for (const source of conditional) {
        if (restore && !restoreProgram && restore.source !== `task:${source.name}`) continue;
        const target = await resolveSpecialist(source, context(source.file), remoteAgents);
        if (!target) continue;
        if (target.exposed) {
          validate(() => readTool(source.file, target.name, rootAgentTool, skills.length > 0));
          if (authored.some(([name]) => name === target.name) || (explicitSearch && target.name === WEB_SEARCH_TOOL_NAME) ||
              target.name === TASK_WAIT || target.name === TASK_CANCEL) {
            turn.log(`${source.file}: the agent already has a tool named "${target.name}".`);
            continue;
          }
        }
        targets.push(target);
      }
      const tools = [...authored];
      let copyTarget: TaskTarget | undefined;
      for (const { source, entries } of toolResults) {
        for (const [name, definition] of entries) {
          if (!childCanUse(definition)) continue;
          if (hasDynamicCopy && source.file === dynamicCopy?.logicalPath &&
              name === "agent" && workflowToolKind(definition) === "agent") {
            const options = validate(() => copyModels(definition, source.file, true));
            copyTarget = { name, agent: copyAgent, exposed: true, description: definition.description, ...options };
            continue;
          }
          if (workflowToolKind(definition) === "agent" || programOptions(definition) !== undefined ||
              targets.some((target) => target.exposed && target.name === name) ||
              (hasTaskControls && (name === TASK_WAIT || name === TASK_CANCEL))) {
            turn.log(`${source.file}: "${name}" conflicts with a managed subagent tool.`);
            continue;
          }
          if (disabled.has(name) && (source.prefix || requiresSandbox(definition))) continue;
          if (tools.some(([taken]) => taken === name) || (explicitSearch && name === WEB_SEARCH_TOOL_NAME)) {
            turn.log(`${source.file}: the agent already has a tool named "${name}". teve keeps the first.`);
            continue;
          }
          tools.push(validate(() => readTool(source.file, name, definition, skills.length > 0)));
        }
      }
      const clash = skills.length > 0 && tools.find(([name]) => name === SKILL_TOOL);
      if (clash) validate(() => {
        throw new Error(`${agentPath}: a tool has the name of the built-in ${SKILL_TOOL} tool.`);
      });

      const built = await assemble({
        model: selection.model, experimentalCacheAwareWaits: selection.modelOptions?.experimentalCacheAwareWaits,
        instructions, skills, connections, tools, targets, remoteAgents, restoreSandbox: restore?.sandbox, check: validate, copyTarget,
      });
      const { modelOptions, reasoning, maxOutputTokens, modelContextWindowTokens } = selection;
      const selectedCache = modelOptions?.promptCache;
      const effectiveCache = selectedCache === undefined ? promptCache : {
        ...promptCache, ...selectedCache,
        ...(selectedCache.anthropic !== undefined && {
          anthropic: { ...promptCache?.anthropic, ...selectedCache.anthropic },
        }),
      };
      const effectiveKeepWarm = selectedCache === undefined || keepWarm === undefined ? keepWarm :
        validate(() => readKeepWarm(config.modelOptions?.promptCacheKeepWarm, effectiveCache?.anthropic?.ttl ?? "5m", `${agentPath}:`));
      const selectedOptions = modelOptions?.providerOptions;
      return {
        ...built,
        dynamic,
        ...(effectiveCache !== undefined && { promptCache: effectiveCache }),
        ...(effectiveKeepWarm !== undefined && { keepWarm: effectiveKeepWarm }),
        manifest: {
          ...built.manifest,
          ...(reasoning !== undefined && { reasoning }),
          ...(maxOutputTokens !== undefined && { maxOutputTokens }),
          ...(modelContextWindowTokens !== undefined && built.manifest.compaction !== undefined && {
            compaction: { ...built.manifest.compaction, contextWindow: modelContextWindowTokens },
          }),
          ...((turn.optedIn || selectedOptions !== undefined) && compaction?.model !== undefined && providerOptions !== undefined && {
            summaryProviderOptions: providerOptions,
          }),
          ...(selectedOptions !== undefined && {
            providerOptions: {
              ...providerOptions,
              ...Object.fromEntries(Object.entries(selectedOptions).map(([provider, options]) =>
                [provider, { ...providerOptions?.[provider], ...options }]
              )),
            },
          }),
        },
      };
    },
  };
}

function deploymentRevision(root: string, required = true): unknown[] {
  const provenance: string[] = [];
  const files = ["pnpm-lock.yaml", "package-lock.json", "yarn.lock", "bun.lock", "bun.lockb"];
  for (let dir = root; ; dir = path.dirname(dir)) {
    const lock = files.find((file) => existsSync(path.join(dir, file)));
    if (lock !== undefined) {
      provenance.push(lock, digest(readFileSync(path.join(dir, lock)).toString("base64")));
      break;
    }
    if (path.dirname(dir) === dir) break;
  }
  const deployment = process.env.TEVE_DEPLOYMENT_REVISION?.trim();
  if (required && !deployment && provenance.length === 0) {
    throw new Error("Dynamic definitions need a project lockfile or an immutable TEVE_DEPLOYMENT_REVISION.");
  }
  return [deployment ?? null, ...provenance];
}

function readSelection(value: unknown, file: string, harness: AgentConfig["harness"]): DynamicModelSelection {
  const label = `${file}: the function that chooses the model`;
  const raw = typeof value === "string" || isDefinedModel(value) ? { model: value } :
    expectObjectRecord(value, `${label} must return a model ID or selection.`);
  const model = raw.model;
  const record = isDefinedModel(model)
    ? { ...expectObjectRecord(plainJson({ ...raw, model: model.id }, label), label), model }
    : expectObjectRecord(plainJson(raw, label), label);
  expectOnlyKnownKeys(record, ["model", "reasoning", "modelContextWindowTokens", "modelOptions", "maxOutputTokens"], label);
  if (!isDefinedModel(record.model) && (typeof record.model !== "string" || record.model.trim() === "")) {
    throw new Error(`${label} must return a nonempty model ID.`);
  }
  const reasoning = record.reasoning;
  if (reasoning !== undefined && !(MODEL_REASONING_LEVELS as readonly string[]).includes(reasoning as string)) {
    throw new Error(`${label} returned an invalid reasoning level.`);
  }
  for (const key of ["modelContextWindowTokens", "maxOutputTokens"] as const) {
    if (record[key] !== undefined && (!Number.isSafeInteger(record[key]) || Number(record[key]) <= 0)) {
      throw new Error(`${label} must return a positive integer for "${key}".`);
    }
  }
  if (harness === "claude-code" && (typeof record.model !== "string" || Object.keys(record).length > 1)) {
    throw new Error(`${label} can only select a model ID on the Claude Code harness.`);
  }
  if (record.modelOptions === undefined) return record as unknown as DynamicModelSelection;
  const options = expectObjectRecord(record.modelOptions, `${label}: "modelOptions" must be an object.`);
  expectOnlyKnownKeys(options, ["promptCache", "providerOptions", "experimentalCacheAwareWaits"], label);
  return {
    ...record as unknown as DynamicModelSelection,
    modelOptions: readModelOptions(file, { model: typeof record.model === "string" ? record.model : record.model.id, modelOptions: options }),
  };
}

function trim(map: Map<string, unknown>, limit: number): void {
  for (const key of map.keys()) {
    if (map.size <= limit) return;
    map.delete(key);
  }
}

/** Loads the optional `teve.config.ts` from the project root. */
export async function loadConfig(root: string): Promise<TeveConfig> {
  const file = listFiles(root).find((name) => /^teve\.config\.(ts|mts|js|mjs)$/.test(name));
  if (!file) return {};
  const modules = await importModules(root, path.join(root, ".teve", "build", "_config"), [path.join(root, file)]);
  return (modules.get(path.join(root, file))?.exports.default as TeveConfig | undefined) ?? {};
}

/**
 * The agents a worker serves. Activities read from it on every call, so
 * `load()` after a file change takes effect without restarting the worker.
 */
export class AgentRegistry {
  private agents = new Map<string, LoadedAgent>();
  private resolved = new Map<string, Promise<LoadedAgent>>();
  private memos = new Map<string, Promise<string>>();

  /**
   * The address that a browser reaches this project's routes at. A sign-in's
   * callback URL starts with it. `teve dev` sets it to its own server, and
   * `TEVE_PUBLIC_URL` overrides it.
   */
  publicUrl: string | undefined;

  log: (message: string) => void = (message) => console.log(message);

  constructor(readonly root: string) {
    rmSync(path.join(root, ".teve", "build"), { recursive: true, force: true });
  }

  async prepareSandboxes(): Promise<void> {
    await Promise.all([...this.agents.values()].map((agent) => agent.sandbox?.prepare()));
  }

  /**
   * Loads every agent from disk and returns one message per agent that failed.
   * A failed agent keeps its last good version, so a typo during `teve dev`
   * does not break sessions that are running.
   */
  async load(): Promise<string[]> {
    const results = await Promise.all(
      findProject(this.root).agents.map((location) =>
        loadAgent(this.root, location, (message) => this.log(message)).then(
          (agent) => ({ name: location.name, agent, error: undefined }),
          (error: unknown) => ({
            name: location.name,
            agent: undefined,
            error: error instanceof Error ? error.message : String(error),
          })
        )
      )
    );
    this.agents = new Map(
      results.flatMap((result) => {
        const agent = result.agent ?? this.agents.get(result.name);
        return agent ? [[result.name, agent] as const, ...(agent.children ?? [])] : [];
      })
    );
    this.resolved.clear();
    this.memos.clear();
    await clearConnectionRuntimeCaches();
    return results.flatMap((result) => (result.error ? [`${result.name}: ${result.error}`] : []));
  }

  async resolve(name: string, at: ResolveTurn): Promise<LoadedAgent> {
    const agent = at.loaded?.name === name ? at.loaded.agent : this.get(name);
    if (agent.resolve === undefined) {
      if (at.child?.model !== undefined) throw new Error("The delegated model is no longer available.");
      return agent;
    }

    // The functions build the agent from its files. A registry whose `get` returns a changed agent
    // would lose its changes here without a word, so it has to build the turn's agent itself.
    const validate = (built: LoadedAgent) => {
      if (built.manifest.name === agent.manifest.name) return built;
      const Failure = at.dynamic === undefined ? Error : DynamicDefinitionError;
      throw new Failure(
        `The registry's get("${name}") returned an agent named "${agent.manifest.name}", and its dynamic definitions built "${built.manifest.name}". A registry that changes what get() returns must override resolve() too.`
      );
    };
    // Each snapshot has its own context and memo bank. A later attempt can rebuild it.
    const specialistModel = at.child?.specialistModel;
    if (at.dynamic !== undefined) return validate(await agent.resolve({ ...at.dynamic, specialistModel }, at.child?.model));

    const key = canonicalJson([name, at.sessionId, at.turn.id,
      ...(agent.manifest.tasks?.dynamic || agent.dynamicSpecialist ? [at.turn.auth, specialistModel] : []),
    ]);
    const cached = this.resolved.get(key);
    if (cached !== undefined) return await cached;

    const build = agent.resolve({
      specialistModel,
      context: {
        session: {
          id: at.sessionId,
          agent: name,
          ...(at.turn.parent !== undefined && { parent: at.turn.parent }),
          name: sessionNameOfWorkflowId(at.sessionId, name),
          auth: { current: at.turn.auth },
        },
        channel: at.turn.channel === undefined ? null : { name: at.turn.channel },
        turn: { id: at.turn.id },
        now: new Date(at.turn.now),
        messages: at.messages,
      },
      memo: (file) => this.memo(canonicalJson([name, at.sessionId, file]), at.abortSignal),
      log: (message) => this.log(message),
    }, at.child?.model);
    const building = build.then(validate);
    this.resolved.set(key, building);
    trim(this.resolved, RESOLVED_KEPT);
    building.catch(() => {
      if (this.resolved.get(key) === building) this.resolved.delete(key);
    });
    return await building;
  }

  private memo(scope: string, abortSignal: AbortSignal): DynamicContext["memo"] {
    const used = new Set<string>();
    return async <T>(key: unknown, run: (info: { abortSignal: AbortSignal }) => T | Promise<T>): Promise<T> => {
      const canonical = canonicalJson(key ?? null);
      if (used.has(canonical)) throw new Error("A dynamic function used one memo key twice in one run. Give each memo its own key.");
      used.add(canonical);

      const id = `${scope}\n${canonical}`;
      let saved = this.memos.get(id);
      if (saved === undefined) {
        const running = (async () => JSON.stringify((await run({ abortSignal })) ?? null))();
        saved = running;
        this.memos.set(id, running);
        trim(this.memos, MEMOS_KEPT);
        running.catch(() => {
          if (this.memos.get(id) === running) this.memos.delete(id);
        });
      }
      return JSON.parse(await saved) as T;
    };
  }

  get(name: string): LoadedAgent {
    const agent = this.agents.get(name);
    if (!agent) throw new Error(`No agent named "${name}". Agents: ${this.names().join(", ") || "none"}.`);
    return agent;
  }

  /** Channel discovery for agents loaded from disk. Virtual agents can supply their own channel mapping. */
  channelsFor(name: string): LoadedAgent["channels"] {
    return this.agents.get(name)?.channels ?? this.get(name).channels;
  }

  names(): string[] {
    return [...this.agents.keys()].filter((name) => !isInternalAgent(name));
  }
}
