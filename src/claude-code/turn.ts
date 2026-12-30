// Adapted from vercel-labs/durable-harness@5440b9daf1c3, packages/harness-claude-code/src/harness.ts.
// Copyright 2026 Vercel Inc. Apache-2.0; see src/vendor/durable-harness/LICENSE.
import { randomUUID } from "node:crypto";
import { mkdtemp, rm } from "node:fs/promises";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { ApplicationFailure, Context, log } from "@temporalio/activity";
import { CancelledFailure } from "@temporalio/common";
import { WorkflowStreamClient } from "@temporalio/workflow-streams/client";
import { addTokenUsage, ZERO_USAGE, type TokenUsage } from "../session-budget.js";
import { rootMessage } from "../shared.js";
import type { ArtifactTarget } from "../tools/media-result.js";
import {
  type AgentManifest,
  CLAUDE_CALL_QUERY,
  CLAUDE_SESSION_QUERY,
  CLAUDE_TOOL_UPDATE,
  CLAUDE_TRANSCRIPT_SIGNAL,
  type ClaudeCallState,
  type ClaudePromptPart,
  type ClaudeSessionPage,
  type ClaudeSteer,
  type ClaudeToolInput,
  type ClaudeToolOutcome,
  type ClaudeTranscriptInput,
  type ClaudeTranscriptLine,
  MODEL_TOPIC,
  type TurnRef,
} from "../types.js";
import { type ClaudeCredentials, limitWindows, type RateLimitInfo } from "./credentials.js";
import { claudeEnv, credentialEnv, credentialProblem, nativeModelId } from "./env.js";
import { TurnInput } from "./input.js";
import { ClaudeMedia, type ClaudeToolContent, IMAGE } from "./media.js";
import { finishedTurn, openCalls, type RecoveryCall, recoveryNote } from "./recovery.js";
import { WorkflowTranscript } from "./transcript.js";
import { agentSdkProblem, CLAUDE_AGENT_SDK, CLAUDE_AGENT_SDK_INSTALL, installedPackage } from "./versions.js";

export interface ClaudeTurnInput {
  agent: string;
  turn: TurnRef;
  recordedManifest?: AgentManifest;
  claudeSession: string;
  promptId: string;
  prompt: ClaudePromptPart[];
  summarize?: boolean;
}

export interface ClaudeTurnResult {
  usage?: TokenUsage;
  text: string;
  silent?: boolean;
  contextTokens?: number;
  read?: string[];
}

export interface ClaudeUsage {
  input_tokens?: number | null;
  output_tokens?: number | null;
  cache_read_input_tokens?: number | null;
  cache_creation_input_tokens?: number | null;
}

export function inputTokens(...reports: (ClaudeUsage | undefined)[]): number | undefined {
  const last = (name: "input_tokens" | "cache_read_input_tokens" | "cache_creation_input_tokens") =>
    reports.findLast((usage) => typeof usage?.[name] === "number")?.[name] ?? undefined;
  const counts = [last("input_tokens"), last("cache_read_input_tokens"), last("cache_creation_input_tokens")];
  if (counts.every((count) => count === undefined)) return undefined;
  return counts.reduce<number>((sum, count) => sum + (count ?? 0), 0);
}

interface ToolResult {
  content: ClaudeToolContent[];
  isError?: boolean;
}

interface SdkMessage {
  type: string;
  subtype?: string;
  rate_limit_info?: RateLimitInfo;
  parent_tool_use_id?: string | null;
  event?: StreamEvent;
  is_error?: boolean;
  result?: string;
  errors?: string[];
  error?: string;
  user_message_uuids?: string[];
}

interface StreamEvent {
  type: string;
  index?: number;
  content_block?: { type?: string };
  delta?: { type?: string; text?: string; stop_reason?: string | null };
  message?: { usage?: ClaudeUsage };
  usage?: ClaudeUsage;
}

export interface ClaudeSdk {
  // biome-ignore lint/suspicious/noExplicitAny: the SDK's own option and message types.
  query(params: { prompt: AsyncIterable<any>; options?: any }): AsyncIterable<unknown> & { close?(): void };
}

interface CallToolRequest {
  params: { name: string; arguments?: Record<string, unknown>; _meta?: Record<string, unknown> };
}

interface McpParts {
  Server: new (
    info: { name: string; version: string },
    options: { capabilities: { tools: Record<string, never> } }
  ) => { setRequestHandler(schema: unknown, handler: (request: CallToolRequest) => Promise<unknown>): void };
  ListToolsRequestSchema: unknown;
  CallToolRequestSchema: unknown;
}

export interface ClaudeTurnDeps {
  manifest: AgentManifest;
  sdk?: () => Promise<ClaudeSdk>;
  env?: Record<string, string | undefined>;
  credentials?: ClaudeCredentials;
  artifacts?: ArtifactTarget;
}

const MCP_SERVER = "teve";
const TOOL_PREFIX = `mcp__${MCP_SERVER}__`;

const CLAUDE_EFFORTS = ["low", "medium", "high", "xhigh", "max"] as const;

export function claudeEffort(
  providerOptions: AgentManifest["providerOptions"]
): (typeof CLAUDE_EFFORTS)[number] | undefined {
  const effort = providerOptions?.anthropic?.effort;
  return CLAUDE_EFFORTS.find((level) => level === effort);
}

const TOOLS_NOTE = `Your only tools are this agent's, the ${TOOL_PREFIX} tools; you have no shell, file, search or web tools of your own.`;
const NO_TOOLS_NOTE = "You have no tools in this session: no shell, file, search or web tools. Answer from the conversation.";

const BARRIER_MS = 10_000;
export const CLAUDE_TOOL_CONCURRENCY = 4;
const DRAIN_MS = 10_000;
const HAND_MS = 2_000;
export const QUEUED_TURN = { ms: 60_000 };
const HEARTBEAT_INTERVAL_MS = 2_000;
const CANCEL_WAIT_MS = 15_000;
export const LIMITED = "ClaudeCodeLimit";
const SETUP = "ClaudeCodeSetup";
export const MAX_TURNS_WRAP_UP_PROMPT =
  "You reached the step limit for this turn. Stop calling tools and write your final answer now: summarize what you completed, include all relevant links or verdicts, and clearly state anything left unfinished.";

export const WORKFLOW_RPC_RETRY = {
  delaysMs: [500, 1_000, 2_000, 3_000, 4_000, 4_000, 4_000] as readonly number[],
};

function hasMatchingCause(error: unknown, matches: (candidate: unknown, text: string) => boolean): boolean {
  let cur: unknown = error;
  for (let depth = 0; depth < 6 && cur !== undefined && cur !== null; depth++) {
    const text = cur instanceof Error ? cur.message : typeof cur === "string" ? cur : "";
    if (matches(cur, text)) return true;
    cur = cur instanceof Error ? cur.cause : undefined;
  }
  return false;
}

export function isTransientWorkflowRpcError(error: unknown): boolean {
  return hasMatchingCause(error, (cur, text) => {
    if (/workflow task in failed state|consistent query buffer is full|deadline exceeded|unavailable|resource exhausted/i.test(text)) {
      return true;
    }
    const code = (cur as { code?: unknown }).code;
    return code === 4 || code === 8 || code === 10 || code === 14;
  });
}

/** Update capacity errors are transient while other viewers or tools hold Update slots. */
export function isInFlightUpdateLimitError(error: unknown): boolean {
  return hasMatchingCause(
    error,
    (_cur, text) => /in-flight updates has been reached|concurrent.*in-flight updates|in-flight updates.*limit|max.*in-flight updates/i.test(text)
  );
}

export function createLimiter(limit: number) {
  const cap = Math.max(1, Math.trunc(limit));
  let active = 0;
  const waiting: (() => void)[] = [];
  return async <T>(run: () => Promise<T>): Promise<T> => {
    if (active < cap) {
      active += 1;
    } else {
      // Transfer permits directly from the releasing caller without decrementing `active`,
      // so a synchronous newcomer cannot jump ahead of a queued waiter or exceed `cap`.
      await new Promise<void>((resolve) => {
        waiting.push(resolve);
      });
    }
    try {
      return await run();
    } finally {
      const next = waiting.shift();
      if (next !== undefined) next();
      else active -= 1;
    }
  };
}

export async function retryWorkflowRpc<T>(
  op: () => Promise<T>,
  signal: AbortSignal,
  shouldRetry: (error: unknown) => boolean = isTransientWorkflowRpcError,
  onRetry?: (error: unknown, attempt: number, delayMs: number) => void
): Promise<T> {
  const delays = WORKFLOW_RPC_RETRY.delaysMs;
  for (let attempt = 0; ; attempt++) {
    if (signal.aborted) throw new CancelledFailure("The turn was cancelled.");
    try {
      return await op();
    } catch (error) {
      if (signal.aborted) throw new CancelledFailure("The turn was cancelled.");
      const delay = delays[attempt];
      if (delay === undefined || !shouldRetry(error)) throw error;
      onRetry?.(error, attempt + 1, delay);
      await new Promise<void>((resolve, reject) => {
        const onAbort = () => {
          clearTimeout(timer);
          reject(new CancelledFailure("The turn was cancelled."));
        };
        const timer = setTimeout(() => {
          signal.removeEventListener("abort", onAbort);
          resolve();
        }, delay);
        if (signal.aborted) onAbort();
        else signal.addEventListener("abort", onAbort, { once: true });
      });
    }
  }
}

export async function loadSdk(): Promise<ClaudeSdk> {
  const problem = agentSdkProblem();
  if (problem !== undefined) throw ApplicationFailure.nonRetryable(problem, SETUP);
  try {
    const name = CLAUDE_AGENT_SDK;
    return (await import(name)) as ClaudeSdk;
  } catch (error) {
    throw ApplicationFailure.nonRetryable(
      `teve could not load ${CLAUDE_AGENT_SDK}: ${rootMessage(error)}. Run: ${CLAUDE_AGENT_SDK_INSTALL}`,
      SETUP
    );
  }
}

function loadMcp(): McpParts {
  const sdk = installedPackage(CLAUDE_AGENT_SDK);
  try {
    if (sdk === undefined) throw new Error(`${CLAUDE_AGENT_SDK} is not installed`);
    const require = createRequire(join(sdk.dir, "package.json"));
    const { Server } = require("@modelcontextprotocol/sdk/server/index.js") as Pick<McpParts, "Server">;
    const schemas = require("@modelcontextprotocol/sdk/types.js") as Omit<McpParts, "Server">;
    return { Server, ListToolsRequestSchema: schemas.ListToolsRequestSchema, CallToolRequestSchema: schemas.CallToolRequestSchema };
  } catch (error) {
    throw ApplicationFailure.nonRetryable(
      `teve could not load @modelcontextprotocol/sdk, which ${CLAUDE_AGENT_SDK} installs: ${rootMessage(error)}. Run: ${CLAUDE_AGENT_SDK_INSTALL}`,
      SETUP
    );
  }
}

const errorResult = (text: string): ToolResult => ({ content: [{ type: "text", text }], isError: true });

function promptContent(parts: readonly ClaudePromptPart[]): string | Record<string, unknown>[] {
  const blocks = parts.map((part): Record<string, unknown> => {
    if (part.type === "text") return { type: "text", text: part.text };
    const kind = part.mediaType.toLowerCase();
    const web = /^https?:/i.test(part.url);
    if (web && IMAGE.test(kind)) return { type: "image", source: { type: "url", url: part.url } };
    if (web && kind === "application/pdf") return { type: "document", source: { type: "url", url: part.url } };
    const name = part.filename ?? "without a name";
    return {
      type: "text",
      text: `The file ${name} (${part.mediaType}) did not reach you: an agent on the Claude Code harness reads a PNG, JPEG, GIF, or WebP image or a PDF from a web address, and this is neither.`,
    };
  });
  return blocks.every((block) => block.type === "text") ? blocks.map((block) => block.text).join("\n\n") : blocks;
}

const unifiedFinish = (reason: string | null | undefined) =>
  reason === "tool_use" ? "tool-calls" : reason === "max_tokens" ? "length" : reason === "refusal" ? "content-filter" : "stop";

export async function runClaudeTurn(input: ClaudeTurnInput, deps: ClaudeTurnDeps): Promise<ClaudeTurnResult> {
  if (deps.manifest.approval || deps.manifest.tools.some((tool) => tool.approval)) {
    throw ApplicationFailure.nonRetryable("Tool approval requires the native harness.", SETUP);
  }
  const context = Context.current();
  const manifest: AgentManifest = input.summarize ? { ...deps.manifest, tools: [], maxSteps: 1 } : deps.manifest;
  if (manifest.tools.some((tool) => tool.clientOutputSchema !== undefined)) {
    throw ApplicationFailure.nonRetryable("Client tools require the native harness.", SETUP);
  }
  // The run that started the activity. A message to the workflow ID alone could reach a later run.
  const { attempt } = context.info;
  const execution = context.info.workflowExecution;
  if (execution === undefined) throw ApplicationFailure.nonRetryable("A Claude Code turn runs only for a session.", SETUP);

  // Start heartbeats before any RPC (credentials lookup, transcript query, or SDK load)
  // so a slow post-deploy workflow replay cannot trigger a 30s heartbeat timeout.
  const heartbeat = setInterval(() => context.heartbeat(), HEARTBEAT_INTERVAL_MS);
  context.heartbeat();
  let home: string | undefined;
  let over = false;
  let transcript: WorkflowTranscript | undefined;
  let stream: WorkflowStreamClient | undefined;
  let onCancel: (() => void) | undefined;

  try {
    const credential = await deps.credentials?.pick({
      agent: input.agent,
      sessionId: execution.workflowId,
      turnId: input.turn.id,
      model: manifest.model,
      attempt,
    });
    const environment = credential === undefined ? (deps.env ?? process.env) : credentialEnv(deps.env ?? process.env, credential);
    const missing = credentialProblem(environment);
    if (missing !== undefined) throw ApplicationFailure.nonRetryable(missing, SETUP);
    let limited = false;
    const reportLimits = (info: RateLimitInfo) => {
      if (info.status === "rejected") limited = true;
      if (credential === undefined || deps.credentials?.report === undefined) return;
      const report = {
        credentialId: credential.id,
        agent: input.agent,
        sessionId: execution.workflowId,
        model: manifest.model,
        status: info.status ?? "allowed",
        windows: limitWindows(info),
      };
      void Promise.resolve()
        .then(() => deps.credentials?.report?.(report))
        .catch((error: unknown) => log.warn("teve could not report the limits of a Claude plan.", { error: rootMessage(error) }));
    };
    const sdk = await (deps.sdk ?? loadSdk)();
    const mcp = manifest.tools.length > 0 ? loadMcp() : undefined;
    const session = context.client.workflow.getHandle(execution.workflowId, execution.runId);
    const send = (lines: ClaudeTranscriptLine[], bytes: number) =>
      retryWorkflowRpc(
        () => session.signal<[ClaudeTranscriptInput]>(CLAUDE_TRANSCRIPT_SIGNAL, { turn: input.turn.id, attempt, lines, bytes }),
        context.cancellationSignal
      );

    // An attempt first tells the session that it runs. From then on the session takes nothing from an earlier
    // attempt that still runs, so what this attempt reads next is all that the earlier ones did.
    if (!input.summarize) await send([], 0);

    const media = new ClaudeMedia(deps.artifacts, (message, error) => log.warn(message, { error: rootMessage(error) }));
    const lines: ClaudeTranscriptLine[] = [];
    for (let from = 0; ; ) {
      const page = await retryWorkflowRpc(
        () => session.query<ClaudeSessionPage, [number]>(CLAUDE_SESSION_QUERY, from),
        context.cancellationSignal
      );
      for (const batch of page.batches) lines.push(...await Promise.all(batch.lines.map((line) => media.hydrate(line))));
      if (page.next >= page.end) break;
      from = page.next;
    }

    const abort = new AbortController();
    let failure: Error | undefined;
    const halt = (error: unknown) => {
      failure ??= error instanceof Error ? error : new Error(String(error));
      abort.abort();
    };
    const activeTranscript = new WorkflowTranscript({
      loaded: lines,
      dehydrate: (line) => media.dehydrate(line),
      send: input.summarize ? async () => undefined : send,
      onFailure: halt,
    });
    transcript = activeTranscript;

    const placed = activeTranscript.hasUser(input.promptId);
    const done = placed ? finishedTurn(lines, input.promptId) : undefined;
    if (done !== undefined) return done.silent ? { text: "", silent: true } : { text: done.text };

    onCancel = () => abort.abort();
    context.cancellationSignal.addEventListener("abort", onCancel);
    if (context.cancellationSignal.aborted) abort.abort();
    const cancelArrives = async (): Promise<boolean> => {
      if (context.cancellationSignal.aborted) return true;
      context.heartbeat();
      let timer: ReturnType<typeof setTimeout> | undefined;
      const arrived = await Promise.race([
        new Promise<boolean>((resolve) => context.cancellationSignal.addEventListener("abort", () => resolve(true), { once: true })),
        new Promise<boolean>((resolve) => {
          timer = setTimeout(() => resolve(false), CANCEL_WAIT_MS);
        }),
      ]);
      clearTimeout(timer);
      return arrived;
    };

    // Reuse the model's tool-call ID across Activity retries so Temporal returns the original outcome.
    const shouldRetryToolUpdate = (error: unknown) =>
      isInFlightUpdateLimitError(error) || isTransientWorkflowRpcError(error);
    const callTool = (call: Omit<ClaudeToolInput, "turn" | "attempt">) =>
      retryWorkflowRpc(
        () =>
          session.executeUpdate<ClaudeToolOutcome, [ClaudeToolInput]>(CLAUDE_TOOL_UPDATE, {
            args: [{ turn: input.turn.id, attempt, ...call }],
            updateId: `claude-tool:${call.callId}`,
          }),
        abort.signal,
        shouldRetryToolUpdate,
        (error, retryAttempt, delayMs) => {
          if (isInFlightUpdateLimitError(error)) {
            log.warn("Temporal in-flight update limit reached during Claude tool call; retrying.", {
              agent: input.agent,
              turn: input.turn.id,
              callId: call.callId,
              tool: call.tool,
              retryAttempt,
              delayMs,
              error: rootMessage(error),
            });
          }
        }
      );
    const outcomeOf = async (call: Omit<ClaudeToolInput, "turn" | "attempt">): Promise<ClaudeToolOutcome | undefined> => {
      let outcome: ClaudeToolOutcome;
      try {
        outcome = await callTool(call);
      } catch (error) {
        // A cancel of the session fails the update before the activity hears of the cancel. Any other failure
        // means that the turn cannot say how the call ended.
        if (!over && !(await cancelArrives())) halt(error);
        return undefined;
      }
      if (over) return undefined;
      if (!outcome.cancelled) return outcome;
      if (!(await cancelArrives())) halt(new Error("The session cancelled the turn."));
      return undefined;
    };

    stream = WorkflowStreamClient.fromWithinActivity({ batchInterval: "100 milliseconds" });
    const parts = stream.topic<Uint8Array>(MODEL_TOPIC);
    const encoder = new TextEncoder();
    const publish = (part: Record<string, unknown>) => {
      if (!input.summarize && !abort.signal.aborted) parts.publish(encoder.encode(JSON.stringify(part)));
    };

    let first: { uuid: string; content: string | Record<string, unknown>[] } = {
      uuid: input.promptId,
      content: promptContent(input.prompt),
    };
    if (placed) {
      const calls: RecoveryCall[] = [];
      for (const call of openCalls(lines, input.promptId)) {
        const name = call.name.startsWith(TOOL_PREFIX) ? call.name.slice(TOOL_PREFIX.length) : call.name;
        const state = await retryWorkflowRpc(
          () => session.query<ClaudeCallState, [string]>(CLAUDE_CALL_QUERY, call.callId),
          context.cancellationSignal
        );
        if (!state.known) {
          calls.push({ ...call, name, status: "not-started" });
          continue;
        }
        const outcome = state.outcome ?? (await outcomeOf({ callId: call.callId, tool: name, input: call.input }));
        if (outcome === undefined) break;
        await media.release(outcome.content);
        if (outcome.endsTurn) return { text: "", silent: true };
        calls.push({ ...call, name, status: outcome.error ? "failed" : "completed", text: outcome.text });
      }
      if (context.cancellationSignal.aborted) throw new CancelledFailure("The turn was cancelled.");
      if (failure !== undefined) throw failure;
      first = { uuid: randomUUID(), content: recoveryNote(calls) };
    }

    const silent = new Set<string>();
    let stopped = false;
    const claudeInput = new TurnInput<Record<string, unknown>>();
    const userMessage = (uuid: string, content: string | Record<string, unknown>[]) => ({
      type: "user",
      message: { role: "user", content },
      parent_tool_use_id: null,
      uuid,
    });
    const handed = new Set<string>();
    const read = new Set<string>();
    const owes = () => [...handed].some((uuid) => !read.has(uuid) && !activeTranscript.folded(uuid));
    const startedOwed = () =>
      [...handed].some((uuid) => !read.has(uuid) && !activeTranscript.folded(uuid) && activeTranscript.hasUser(uuid));
    let more = false;
    let queued = false;
    const hand = async (steer: ClaudeSteer) => {
      if (handed.has(steer.uuid) || activeTranscript.hasUser(steer.uuid)) return;
      handed.add(steer.uuid);
      let timer: ReturnType<typeof setTimeout> | undefined;
      const taken = await Promise.race([
        claudeInput.push({ ...userMessage(steer.uuid, promptContent(steer.prompt)), priority: "next" }),
        new Promise<true>((resolve) => {
          timer = setTimeout(() => resolve(true), HAND_MS);
        }),
      ]);
      clearTimeout(timer);
      if (!taken) handed.delete(steer.uuid);
    };
    let steerQueue: Promise<void> = Promise.resolve();
    const enqueueSteers = (steers: readonly ClaudeSteer[]) => {
      if (steers.length === 0) return Promise.resolve();
      const next = steerQueue.then(async () => {
        for (const steer of steers) {
          if (over || abort.signal.aborted) return;
          await hand(steer);
        }
      });
      steerQueue = next.catch(() => undefined);
      return next;
    };
    // Leave Temporal Update slots available for session readers, steering, and cancellation.
    const limitTool = createLimiter(CLAUDE_TOOL_CONCURRENCY);
    const runTool = async (request: CallToolRequest): Promise<ToolResult> => {
      const { name, arguments: args = {}, _meta: meta } = request.params;
      const callId = meta?.["claudecode/toolUseId"];
      if (typeof callId !== "string") return errorResult(`${name} was not run: the call carries no tool_use id.`);
      if (over || abort.signal.aborted) return await new Promise<ToolResult>(() => undefined);

      type DispatchResult =
        | { kind: "stop" }
        | { kind: "error"; result: ToolResult }
        | { kind: "outcome"; outcome: ClaudeToolOutcome };

      const dispatched = await limitTool(async (): Promise<DispatchResult> => {
        if (over || abort.signal.aborted) return { kind: "stop" };
        try {
          await activeTranscript.barrier(callId, BARRIER_MS);
        } catch (error) {
          if (over || abort.signal.aborted) return { kind: "stop" };
          return { kind: "error", result: errorResult(`${name} was not run: ${rootMessage(error)}.`) };
        }
        if (over || abort.signal.aborted) return { kind: "stop" };
        const outcome = await outcomeOf({ callId, tool: name, input: args });
        if (outcome === undefined) return { kind: "stop" };
        await media.release(outcome.content);
        return { kind: "outcome", outcome };
      });

      if (dispatched.kind === "stop") return await new Promise<ToolResult>(() => undefined);
      if (dispatched.kind === "error") return dispatched.result;

      const { outcome } = dispatched;
      if (outcome.endsTurn) silent.add(callId);
      // Hand off steers outside `limitTool` (the Temporal Update already finished) and
      // serialize them so concurrent finishers preserve steer delivery order.
      await enqueueSteers(outcome.steer ?? []);
      if (over || abort.signal.aborted) return await new Promise<ToolResult>(() => undefined);
      const content = outcome.content === undefined
        ? [{ type: "text" as const, text: outcome.text }]
        : await media.toolContent(outcome.content);
      return { content, ...(outcome.error && { isError: true }) };
    };
    let server: InstanceType<McpParts["Server"]> | undefined;
    if (mcp !== undefined) {
      server = new mcp.Server({ name: MCP_SERVER, version: "1.0.0" }, { capabilities: { tools: {} } });
      server.setRequestHandler(mcp.ListToolsRequestSchema, async () => ({
        tools: manifest.tools.map((tool) => ({
          name: tool.name,
          description: tool.description,
          inputSchema: { type: "object", ...tool.inputSchema },
          ...(tool.readOnly === true && { annotations: { readOnlyHint: true } }),
        })),
      }));
      server.setRequestHandler(mcp.CallToolRequestSchema, runTool);
    }

    const effort = claudeEffort(manifest.providerOptions);
    home = await mkdtemp(join(tmpdir(), "teve-claude-"));
    let stderr = "";
    let started: ClaudeUsage | undefined;
    let contextTokens: number | undefined;
    let totalUsage: TokenUsage | undefined;
    const measured = () => {
      const named = [...handed].filter((uuid) => read.has(uuid));
      return { ...(contextTokens !== undefined && { contextTokens }), ...(named.length > 0 && { read: named }), ...(totalUsage !== undefined && { usage: totalUsage }) };
    };

    const runSdkQuery = async (config: {
      prompt: TurnInput<Record<string, unknown>>;
      sessionStore: WorkflowTranscript;
      allowedTools: readonly string[];
      systemPromptNote: string;
      maxTurns: number;
      withMcp: boolean;
      textIdPrefix: string;
      onResult: (message: SdkMessage) => "break" | undefined;
      onMessageStart?: () => void;
      resultTimeoutMs: () => number;
      onResultTimeout?: () => "continue" | undefined;
      onError: (error: unknown) => void;
    }): Promise<{ result: SdkMessage | undefined; text: string }> => {
      const queryOptions = {
        model: nativeModelId(manifest.model),
        cwd: home!,
        env: claudeEnv({ home: home!, configDir: join(home!, "config") }, environment),
        tools: [],
        ...(config.withMcp && server !== undefined && {
          mcpServers: { [MCP_SERVER]: { type: "sdk", name: MCP_SERVER, instance: server } },
        }),
        allowedTools: [...config.allowedTools],
        permissionMode: "dontAsk",
        strictMcpConfig: true,
        settingSources: [],
        persistSession: true,
        sessionStore: config.sessionStore,
        sessionStoreFlush: "eager",
        includePartialMessages: true,
        systemPrompt: {
          type: "preset",
          preset: "claude_code",
          append: [config.systemPromptNote, manifest.instructions].filter(Boolean).join("\n\n"),
          snapshot: true,
        },
        ...(config.sessionStore.hasSession ? { resume: input.claudeSession } : { sessionId: input.claudeSession }),
        maxTurns: config.maxTurns,
        ...(effort !== undefined && { effort }),
        ...(config.withMcp && {
          hooks: {
            PostToolUse: [
              {
                hooks: [
                  async (hook: { tool_use_id?: string }) => {
                    if (hook.tool_use_id === undefined || !silent.has(hook.tool_use_id)) return {};
                    stopped = true;
                    return { continue: false, stopReason: "The turn ended without a reply." };
                  },
                ],
              },
            ],
          },
        }),
        abortController: abort,
        stderr: (data: string) => {
          stderr = (stderr + data).slice(-2_000);
        },
      };

      let queryResult: SdkMessage | undefined;
      let queryText = "";
      let stopTimer: ReturnType<typeof setTimeout> | undefined;
      const open = new Set<string>();
      const query = sdk.query({ prompt: config.prompt, options: queryOptions });
      try {
        const messages = query[Symbol.asyncIterator]();
        const drained = Symbol("drained");
        const waited = Symbol("waited");
        // The message that the loop waits for. A wait that a timer ends keeps it, so the next wait reads the same message.
        let pending: Promise<IteratorResult<unknown>> | undefined;
        const stoppedLong = new Promise<typeof drained>((resolve) => {
          const arm = () => {
            stopTimer = setTimeout(() => resolve(drained), DRAIN_MS);
          };
          if (abort.signal.aborted) arm();
          else abort.signal.addEventListener("abort", arm, { once: true });
        });
        while (true) {
          let timer: ReturnType<typeof setTimeout> | undefined;
          pending ??= messages.next();
          const next = await Promise.race([
            pending,
            stoppedLong,
            ...(queryResult === undefined
              ? []
              : [
                  new Promise<typeof waited>((resolve) => {
                    timer = setTimeout(() => resolve(waited), config.resultTimeoutMs());
                  }),
                ]),
          ]).finally(() => clearTimeout(timer));
          if (next === waited && config.onResultTimeout?.() === "continue") {
            queryResult = undefined;
            continue;
          }
          if (next === drained || next === waited || next.done) break;
          pending = undefined;
          const message = next.value as SdkMessage;
          if (message.type === "result") {
            queryResult = message;
            if (config.onResult(message) === "break") break;
          } else if (message.type === "rate_limit_event" && message.rate_limit_info !== undefined) {
            reportLimits(message.rate_limit_info);
          } else if (message.type === "assistant" && message.error === "rate_limit") {
            limited = true;
          } else if (message.type === "system" && message.subtype === "mirror_error") {
            halt(new Error(`The Agent SDK dropped lines of the transcript: ${message.error ?? "no reason given"}`));
          } else if (message.type === "stream_event" && message.event !== undefined && !message.parent_tool_use_id) {
            const event = message.event;
            const id = `${config.textIdPrefix}${String(event.index ?? 0)}`;
            if (event.type === "message_start") {
              if (more) {
                queryResult = undefined;
                config.onMessageStart?.();
              }
              queryText = "";
              started = event.message?.usage;
              contextTokens = inputTokens(started) ?? contextTokens;
            } else if (event.type === "content_block_start" && event.content_block?.type === "text") {
              open.add(id);
              publish({ type: "text-start", id });
            } else if (event.type === "content_block_delta" && event.delta?.type === "text_delta" && event.delta.text) {
              queryText += event.delta.text;
              publish({ type: "text-delta", id, delta: event.delta.text });
            } else if (event.type === "content_block_stop" && open.delete(id)) {
              publish({ type: "text-end", id });
            } else if (event.type === "message_delta" && event.delta?.stop_reason != null) {
              const { usage } = event;
              contextTokens = inputTokens(started, usage) ?? contextTokens;
              if (started !== undefined || usage !== undefined) {
                totalUsage = addTokenUsage(totalUsage ?? ZERO_USAGE, {
                  inputTokens: inputTokens(started, usage) ?? 0,
                  outputTokens: usage?.output_tokens ?? started?.output_tokens ?? 0,
                  cacheReadTokens: usage?.cache_read_input_tokens ?? started?.cache_read_input_tokens ?? 0,
                  cacheWriteTokens: usage?.cache_creation_input_tokens ?? started?.cache_creation_input_tokens ?? 0,
                });
              }
              const cached = (usage?.cache_read_input_tokens ?? 0) + (usage?.cache_creation_input_tokens ?? 0);
              publish({
                type: "finish",
                finishReason: { unified: unifiedFinish(event.delta.stop_reason), raw: event.delta.stop_reason },
                usage: {
                  inputTokens: {
                    total: usage?.input_tokens == null ? undefined : usage.input_tokens + cached,
                    noCache: usage?.input_tokens ?? undefined,
                    cacheRead: usage?.cache_read_input_tokens ?? undefined,
                    cacheWrite: usage?.cache_creation_input_tokens ?? undefined,
                  },
                  outputTokens: { total: usage?.output_tokens ?? undefined, text: undefined, reasoning: undefined },
                },
              });
            }
          }
        }
      } catch (error) {
        if (queryResult === undefined && failure === undefined && !abort.signal.aborted) {
          config.onError(error);
        }
      } finally {
        clearTimeout(stopTimer);
        config.prompt.end();
        query.close?.();
      }
      return { result: queryResult, text: queryText };
    };

    void claudeInput.push(userMessage(first.uuid, first.content));
    const another = () => {
      stopped = false;
      more = false;
      queued = true;
    };
    const { result, text } = await runSdkQuery({
      prompt: claudeInput,
      sessionStore: activeTranscript,
      allowedTools: manifest.tools.map((tool) => `${TOOL_PREFIX}${tool.name}`),
      systemPromptNote: server !== undefined ? TOOLS_NOTE : NO_TOOLS_NOTE,
      maxTurns: manifest.maxSteps,
      withMcp: true,
      textIdPrefix: "",
      onResult: (message) => {
        for (const uuid of message.user_message_uuids ?? []) read.add(uuid);
        if (queued) for (const uuid of handed) if (activeTranscript.hasUser(uuid) && !activeTranscript.folded(uuid)) read.add(uuid);
        queued = false;
        const answered = message.subtype === "success" && !message.is_error;
        more = answered && owes();
        if (!more) claudeInput.end();
        if (!answered && owes()) return "break";
        return undefined;
      },
      onMessageStart: another,
      resultTimeoutMs: () => (more ? QUEUED_TURN.ms : DRAIN_MS),
      onResultTimeout: () => {
        if (more && startedOwed()) {
          another();
          return "continue";
        }
        return undefined;
      },
      onError: (error) => {
        throw new Error(`Claude Code stopped before the turn ended: ${rootMessage(error)}${stderr ? ` (${stderr.trim()})` : ""}`);
      },
    });

    if (context.cancellationSignal.aborted) throw new CancelledFailure("The turn was cancelled.");
    // The lines that Claude Code wrote as the turn ended reach the session before the turn returns.
    await new Promise((resolve) => setTimeout(resolve, 30));
    await activeTranscript.flush().catch(halt);
    if (failure !== undefined) throw failure;
    if (result === undefined) {
      throw new Error(`Claude Code stopped before the turn ended.${stderr ? ` (${stderr.trim()})` : ""}`);
    }
    if (stopped) return { text: "", silent: true, ...measured() };
    if (result.subtype === "success" && !result.is_error) return { text: result.result ?? "", ...measured() };
    // A step-limited turn gets one tool-free call to finish the answer.
    if (result.subtype === "error_max_turns" && !input.summarize) {
      const wrapTranscript = new WorkflowTranscript({
        loaded: [...activeTranscript.all()],
        dehydrate: (line) => media.dehydrate(line),
        send,
        onFailure: halt,
      });
      transcript = wrapTranscript;
      const wrapInput = new TurnInput<Record<string, unknown>>();
      void wrapInput.push(userMessage(randomUUID(), MAX_TURNS_WRAP_UP_PROMPT));
      const { result: wrapResult, text: wrapText } = await runSdkQuery({
        prompt: wrapInput,
        sessionStore: wrapTranscript,
        allowedTools: [],
        systemPromptNote: NO_TOOLS_NOTE,
        maxTurns: 1,
        withMcp: false,
        textIdPrefix: "wrap-",
        onResult: () => {
          wrapInput.end();
          return undefined;
        },
        resultTimeoutMs: () => DRAIN_MS,
        onError: (error) => {
          log.warn("Wrap-up call after maxSteps failed.", { agent: input.agent, turn: input.turn.id, error: rootMessage(error) });
        },
      });
      if (context.cancellationSignal.aborted) throw new CancelledFailure("The turn was cancelled.");
      await new Promise((resolve) => setTimeout(resolve, 30));
      await wrapTranscript.flush().catch(halt);
      if (failure !== undefined) throw failure;
      const finalText =
        (wrapResult?.subtype === "success" && !wrapResult.is_error ? wrapResult.result : undefined) ?? wrapText;
      if (finalText.trim() !== "") return { text: finalText, ...measured() };
      if (limited && credential !== undefined) {
        const reason = wrapResult?.errors?.join("; ") || wrapResult?.result || "Rate limit reached during wrap-up.";
        throw ApplicationFailure.retryable(reason, LIMITED);
      }
      throw ApplicationFailure.nonRetryable(
        "The turn reached its step limit without writing a final answer.",
        "ClaudeCodeMaxTurns"
      );
    }
    if (result.subtype === "error_max_turns") {
      if (text.trim() !== "") return { text, ...measured() };
      throw ApplicationFailure.nonRetryable(
        "The turn reached its step limit without writing a final answer.",
        "ClaudeCodeMaxTurns"
      );
    }
    const reason = result.errors?.join("; ") || result.result || `Claude Code ended the turn with ${result.subtype}.`;
    if (limited && credential !== undefined) throw ApplicationFailure.retryable(reason, LIMITED);
    throw ApplicationFailure.nonRetryable(reason, "ClaudeCodeTurn");
  } catch (error) {
    if (context.cancellationSignal.aborted && !(error instanceof CancelledFailure)) {
      throw new CancelledFailure("The turn was cancelled.");
    }
    if (!(error instanceof CancelledFailure)) {
      log.warn("A Claude Code turn failed.", { agent: input.agent, turn: input.turn.id, error: rootMessage(error) });
    }
    throw error;
  } finally {
    over = true;
    clearInterval(heartbeat);
    if (onCancel !== undefined) context.cancellationSignal.removeEventListener("abort", onCancel);
    await transcript?.flush().catch(() => undefined);
    await stream?.[Symbol.asyncDispose]().catch(() => undefined);
    if (home !== undefined) await rm(home, { recursive: true, force: true }).catch(() => undefined);
  }
}
