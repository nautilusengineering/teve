import { ActivityState, withActivityState, withoutWorkflowStepState, WorkflowStepStateError } from "./activity-state.js";
import { STATE_TOOL_FAILURE, stateReadResult, type StateChange, type StateReadResult, type StateSnapshot } from "./session-state.js";
import { callCredentialedModel, type CredentialedModelCall, type CredentialedModelAttempt } from "./credentialed-model-activity.js";
import { MODEL_HEARTBEAT_INTERVAL_MS, type Model } from "./model-activity.js";
import type { CredentialModel } from "./model-credentials.js";
import { readProjectInstructions } from "./extensions.js";
import { clientToolValue } from "./client-tool-schema.js";
import type { Approval, ApprovalContext, ApprovalResponse, ApprovalResponseDecision, ConnectionToolAnnotations } from "./approval/definition.js";
import { APPROVAL_INPUT_BYTES, approvalMemoryKey, checkApprovalDefinition, evaluateApproval, parsePositiveDuration, type ApprovalClearance, type ApprovalMemory, type EvaluatedApproval } from "./approval/evaluation.js";
import { catalogCallName, CALL_TOOL_NAME, SEARCH_TOOL_NAME } from "./connections/catalog-tools.js";
import { type CatalogCall, subscriptionSources } from "./connections/catalog.js";
import { ConnectionApprovalActiveKey } from "./connections/shims/eve.js";
import { flattenToolModelOutput } from "./sandbox/builtin-tools.js";
import { defaultToolModelOutput } from "./vendor/eve/tools/model-output.js";
import { fromJSONSchema } from "zod";
import { approvalExempt, isManagedTaskTool, isTaskRead } from "./execution/tasks/tools.js";
import { delegatedActivities } from "./subagents/session.js";
import { agentModelValidationSchema } from "./execution/tasks/schema.js";
import { remoteActivities } from "./subagents/http.js";
import { isInternalAgent } from "./subagents/discovery.js";
import { validChildBinding } from "./execution/tasks/path.js";
import { CHILD_BINDING_QUERY, TASK_IDLE_MS, type ChildBinding } from "./execution/tasks/types.js";
import { inlineToolAuthorization } from "./tools/inline-auth.js";
import { INLINE_SIGN_IN_REQUIRED, type InlineAuthOutcome, type InlineAuthPhase } from "./tool-auth-ref.js";
import { ApplicationFailure, Context, log } from "@temporalio/activity";
import { WithStartWorkflowOperation, WorkflowNotFoundError, WorkflowUpdateFailedError } from "@temporalio/client";
import type { Workflow } from "@temporalio/common";
import {
  type ChannelRecord,
  deliverSegment,
  projectDynamicChannel,
  receiveDelivery,
  type SegmentCheckpoint,
  type SegmentInput,
  type SegmentResult,
} from "./channels/deliver.js";
import { channelTo } from "./channels/host.js";
import type { SessionAuthContext } from "./channels/shims/channel.js";
import { UNKNOWN_WINDOW_THRESHOLD } from "./compaction.js";
import type { ClaudeCredentials } from "./claude-code/credentials.js";
import { type ClaudeSdk, type ClaudeTurnInput, type ClaudeTurnResult, runClaudeTurn } from "./claude-code/turn.js";
import {
  callConnection,
  type CompletedSignIn,
  connectionConfigFingerprint,
  type ConnectionToolResult,
  PUBLIC_URL_ENV,
  type StartedSignIn,
  startConnectionSignIn,
} from "./connections/runtime.js";
import type { ModelMessage } from "ai";
import {
  isAuthoredWorkflowTool,
  type DynamicChannel,
  type DynamicContext,
  type ModelStepSummary,
  type ToolAnswer,
  type ToolAskOptions,
  type ToolContext,
  type ToolDefinition,
  type ToolQuestion,
  type WorkflowToolContext,
  type WorkflowToolDefinition,
} from "./define.js";
import {
  assertWorkflowToolBudget,
  normalizeJournalJson,
  validateToolQuestion,
  type WorkflowToolJournalEntry,
  type WorkflowToolState,
  type WorkflowToolSuspendRequest,
  type WorkflowToolSuspendResult,
} from "./workflow-tool.js";
import { DYNAMIC_RESULT_BYTES, DYNAMIC_SNAPSHOT_LIMIT, DYNAMIC_SNAPSHOT_PAGED, stepDelta, type DynamicPage, type DynamicPageCursor } from "./dynamic-state.js";
import {
  assertJsonBudget, digest, DynamicDefinitionError, dynamicMemos, MissingOfferingMemoError, offeringVersion, plainJson, readStepPreparation,
} from "./dynamic-step.js";
import type { TokenUsage } from "./session-budget.js";
import { PROGRAM_LIMITS } from "./execution/code-mode/limits.js";
import { callableInProgram } from "./execution/code-mode/catalog.js";
import type { ProgramStepInput } from "./execution/code-mode/types.js";
import { type AgentRegistry, type LoadedAgent, type LoadedTool, type DynamicTurn, activityLabelOf, checkEndsTurn, endsTurnDescription, endsTurnMode, toSchema } from "./loader.js";
import {
  type HookCheckpoint,
  runHookLinesSegment,
  runTurnHooksSegment,
} from "./hooks/runtime.js";
import {
  HOOK_ACTION_SIGNAL,
  type HookContextInput,
  type HookLinesInput,
  type HookLinesResult,
  type HookTurnInput,
  type HookTurnResult,
} from "./hooks/types.js";
import {
  type MemoryCapturePhase,
  type MemoryDefinition,
  type MemoryScopeContext,
  memoryOperationId,
  qualifyMemoryTools,
  type MemoryCaptureHandler,
  type MemoryOperationContext,
  type RecalledMessage,
  readRecall,
  recalledMessage,
  resolveMemoryScope,
} from "./memory.js";
import type { AgentPromptCacheDefinition, ModelCacheProfile } from "./prompt-cache.js";
import type { AgentSandbox, OpenedSandbox, SandboxSessionEndReason, SandboxSessionState } from "./sandbox/runtime.js";
import { ContextContainer, contextScopeValue, contextStorage, SandboxKey, withContextScopeValue } from "./sandbox/shims/context.js";
import {
  dispatchFixedSchedule,
  dispatchOccurrence,
  type FixedScheduleRun,
  type OccurrenceHost,
  type OccurrenceInput,
  occurrenceHost,
  PermanentScheduleError,
  reportOccurrenceFailure,
  setScheduleCaller,
} from "./schedules/runtime.js";
import { msToNumber } from "@temporalio/common/lib/time.js";
import { artifactScope, releaseToolArtifactMedia, toolArtifactTarget, updateToolArtifactLease, type ToolArtifactStorage } from "./tool-artifacts.js";
import { archiveToolClientResult, projectStoredToolResult } from "./tools/media-result.js";
import { withToolMedia } from "./tools/read-file-media.js";
import { toolLabels } from "./tools/labels.js";
import { callProgress, toolOutputOf } from "./tools/progress.js";
import type { ScheduleHost } from "./schedules/shims/eve.js";
import { readSessionStream } from "./session-stream.js";
import {
  registerChannelSubscription, retireSessionSubscriptions as retireSubscriptions, stopChannelSubscription,
} from "./subscriptions/client.js";
import { sameSubscriptionCaller } from "./subscriptions/identity.js";
import { deliveryIdempotencyKey } from "./subscriptions/keys.js";
import { parseSubscriptionStop, prepareChannelSubscription } from "./subscriptions/tools.js";
import {
  type CommitSubscriptionInput, DELIVER_EVENT_UPDATE, type DeliverSubscriptionEventInput,
  type DeliverSubscriptionEventResult, type PrepareSubscriptionInput, SESSION_QUEUE_MAX_BYTES,
  SUBSCRIPTION_CAPACITY_ERROR, SUBSCRIPTION_DEADLINE_EXPIRED, SUBSCRIPTION_INVALID_REQUEST,
  SUBSCRIPTION_LINEAGE_MISMATCH_ERROR, SUBSCRIPTION_QUEUE_FULL_ERROR, SUBSCRIPTION_REVOKED_ERROR,
  SUBSCRIPTION_REGISTRATION_REJECTED, SubscriptionCapacityError,
  type SessionSubscriptionAdmissionResult, type SessionSubscriptionDelivery,
} from "./subscriptions/types.js";
import {
  type AgentManifest,
  DYNAMIC_FRAME_QUERY,
  type DynamicFrame,
  type DynamicMemoBank,
  type PreparedModelStep,
  EVENTS_TOPIC,
  isDelegatedWorkflowId,
  MESSAGE_UPDATE,
  MESSAGES_QUERY,
  type MessageInput,
  MODEL_TOPIC,
  type SandboxPatch,
  type SandboxRecord,
  sessionNameOfWorkflowId,
  SESSION_WORKFLOW,
  type SessionInput,
  type ToolOutputMode,
  type ToolManifest,
  type ToolOfferingReference,
  type ToolResultViews,
  type ToolSessionRef,
  type TurnOutcome,
  type TurnRef,
  type TurnIdentity,
} from "./types.js";
import { REPLY_TOOL_NAME } from "./vendor/eve/protocol/reply-tool.js";
import { withModelCall } from "./vendor/eve/connections/runtime/identity-hold.js";
import type { Answer } from "./vendor/eve/shared/input.js";

export interface RunToolInput {
  conditionalEndsTurn?: true;
  delegatingModel?: string;
  stateReadRunId?: string;
  sessionState?: StateSnapshot;
  stateOperation?: number;
  connectionName?: string;
  connectionOperation?: { version: string; annotations?: ConnectionToolAnnotations };
  deferredSource?: string;
  agent: string;
  tool: string;
  input: unknown;
  callId: string;
  turn?: TurnRef;
  session?: ToolSessionRef;
  outputMode?: ToolOutputMode;
  offering?: ToolOfferingReference;
  approval?: ApprovalClearance;
  clientTool?: true;
  programTool?: true;
  projectStartLabel?: true;
  startLabel?: string;
  programAgent?: { target: string; input: unknown };
  clientDeclaration?: { inputSchema: ToolManifest["inputSchema"]; policyRevision: string };
  inlineAuthMode?: "v1" | "v2";
  inlineAuthPhase?: InlineAuthPhase;
  workflowTool?: WorkflowToolState;
  stepSnapshotId?: string;
  channel?: TurnIdentity["channel"] | null;
}

export interface RecallMemoryInput {
  agent: string;
  turn: TurnRef;
  sequence: number;
  input: ModelMessage[];
}

export interface CaptureMemoryInput {
  agent: string;
  phase: MemoryCapturePhase;
  turn: TurnRef | null;
  sequence: number;
  input: ModelMessage[];
  messages: ModelMessage[];
  compaction?: { modelId: string; usageInputTokens: number | null };
  step?: number;
}

export interface ActivityOptions {
  wrapCredentialedModel?: (model: CredentialModel) => Model;
  toolArtifacts?: ToolArtifactStorage;
  modelProfile?: (modelId: string, promptCache: AgentPromptCacheDefinition | undefined) => ModelCacheProfile | undefined;
  keepsWarm?: (modelId: string) => boolean;
  contextWindow?: (modelId: string) => Promise<number | undefined>;
  claudeSdk?: () => Promise<ClaudeSdk>;
  claudeCredentials?: ClaudeCredentials;
  claudeTranscriptLimitBytes?: number;
}

export interface RunSandboxToolInput extends RunToolInput {
  sandbox: SandboxRecord;
  sandboxSession: string;
}

export interface SandboxToolResult {
  endsTurn?: boolean;
  label?: string;
  stateChange?: StateChange;
  inlineAuthResult?: "v2";
  output?: unknown;
  views?: ToolResultViews;
  inlineAuth?: InlineAuthOutcome;
  /**
   * Set when one of the sandbox tools failed: a command that exits with an
   * error, a file that does not exist. The activity still completes, so the
   * workflow keeps `sandbox`.
   */
  error?: string;
  sandbox?: SandboxPatch;
  workflowSuspend?: WorkflowToolSuspendResult;
}

export interface RunConnectionToolInput extends RunToolInput {
  deferredSchedule?: true;
  inspect?: true;
  turnId: string;
  auth: SessionAuthContext | null;
  completed?: CompletedSignIn[];
}

export interface StartSignInInput {
  agent: string;
  connection: string;
  turnId: string;
  turn?: TurnRef;
  offering?: ToolOfferingReference;
  auth: SessionAuthContext | null;
  attemptId: string;
  /** The secret part of the callback URL. The session accepts only a callback that has it. */
  nonce: string;
}

export interface StopIdleSandboxInput {
  agent: string;
  sandboxSession: string;
  session: SandboxSessionState | null;
}

export interface EndSandboxInput extends StopIdleSandboxInput {
  reason: SandboxSessionEndReason;
}

export interface ReceiveFromChannelInput {
  sessionState?: StateSnapshot;
  stateOperation?: number;
  agent: string;
  sessionId: string;
  turnId: string;
  channel: ChannelRecord;
  delivery: { message?: string; answers?: readonly Answer[]; state?: unknown };
  auth: SessionAuthContext | null;
}

export type DeliverToChannelInput = SegmentInput & { agent: string; sessionState?: StateSnapshot; stateOperation?: number };

export interface SendToSessionInput {
  agent: string;
  workflowId: string;
  message: MessageInput;
}

export type ScheduleOccurrenceActivityInput = OccurrenceInput & { agent: string };

const HEARTBEAT_INTERVAL_MS = 4_000;
const workflowToolStep = Symbol("workflow-tool-step");

async function runWorkflowToolExecution(
  definition: WorkflowToolDefinition,
  value: unknown,
  baseCtx: ToolContext,
  recorded: readonly WorkflowToolJournalEntry[],
  cancellationSignal: AbortSignal,
): Promise<{ kind: "done"; output: unknown } | { kind: "suspend"; workflowSuspend: WorkflowToolSuspendResult }> {
  let cursor = 0;
  const appended: WorkflowToolJournalEntry[] = [];
  let suspended: WorkflowToolSuspendResult | undefined;
  const suspendReady = Promise.withResolvers<WorkflowToolSuspendResult>();
  const never = <T>(): Promise<T> => new Promise<T>(() => {});
  const recordEntry = (entry: WorkflowToolJournalEntry) => {
    appended.push(entry);
    assertWorkflowToolBudget([...recorded, ...appended]);
  };
  const replay = <K extends WorkflowToolJournalEntry["kind"]>(
    kind: K,
    stepName?: string,
  ): Extract<WorkflowToolJournalEntry, { kind: K }> | undefined => {
    if (cursor >= recorded.length) return undefined;
    const entry = recorded[cursor++]!;
    if (entry.kind !== kind || (kind === "step" && (entry as Extract<WorkflowToolJournalEntry, { kind: "step" }>).name !== stepName)) {
      const expected = kind === "step" ? `step "${stepName}"` : kind;
      const actual = entry.kind === "step" ? entry.name : entry.kind;
      throw new Error(
        `Workflow tool replay mismatch at step ${cursor - 1}: expected ${expected}, recorded "${actual}". Make sure code before ctx.ask() or ctx.sleep() is deterministic or wrapped in ctx.step().`
      );
    }
    return entry as Extract<WorkflowToolJournalEntry, { kind: K }>;
  };
  const triggerSuspend = (request: WorkflowToolSuspendRequest): Promise<never> => {
    if (suspended === undefined) {
      const placeholder: WorkflowToolJournalEntry =
        request.kind === "ask"
          ? { kind: "ask", answer: { status: "cancelled" } }
          : { kind: "sleep", result: { waitedSeconds: request.ms / 1_000 } };
      assertWorkflowToolBudget([...recorded, ...appended, placeholder]);
      suspended = { suspend: request, entries: appended };
      suspendReady.resolve(suspended);
    }
    return never();
  };
  const workflowCtx = {
    async step<T>(name: string, fn: () => T | Promise<T>): Promise<T> {
      if (suspended !== undefined) return never();
      if (typeof name !== "string" || name.trim() === "") throw new Error("ctx.step(name, fn) requires a non-empty step name.");
      if (typeof fn !== "function") throw new Error("ctx.step(name, fn) requires a function.");
      const previous = replay("step", name);
      if (previous !== undefined) return structuredClone(previous.output) as T;
      const stepOutput = await Promise.resolve().then(() => withoutWorkflowStepState(() => withContextScopeValue(workflowToolStep, baseCtx.to, fn))).catch((error: unknown) => {
        if (error instanceof WorkflowStepStateError) throw ApplicationFailure.nonRetryable(error.message);
        throw error;
      });
      if (suspended !== undefined) return never();
      const normalized = normalizeJournalJson(stepOutput, `ctx.step("${name}") output`);
      recordEntry({ kind: "step", name, output: normalized });
      return structuredClone(normalized) as T;
    },
    async ask(question: ToolQuestion, askOptions?: ToolAskOptions): Promise<ToolAnswer> {
      if (suspended !== undefined) return never();
      const validated = validateToolQuestion(question);
      const previous = replay("ask");
      if (previous !== undefined) return structuredClone(previous.answer);
      if (askOptions?.signal?.aborted || cancellationSignal.aborted) {
        const answer: ToolAnswer = { status: "cancelled" };
        recordEntry({ kind: "ask", answer });
        return answer;
      }
      return await triggerSuspend({ kind: "ask", question: validated });
    },
    async sleep(duration: Parameters<WorkflowToolContext["sleep"]>[0]): Promise<{ waitedSeconds?: number; interrupted?: boolean }> {
      if (suspended !== undefined) return never();
      const ms = parsePositiveDuration(duration, "ctx.sleep(duration)");
      const previous = replay("sleep");
      if (previous !== undefined) return structuredClone(previous.result);
      return await triggerSuspend({ kind: "sleep", ms });
    },
  };
  const ctx = Object.defineProperties(workflowCtx, Object.getOwnPropertyDescriptors(baseCtx)) as WorkflowToolContext;
  const finished = Promise.resolve().then(() => definition.execute(value, ctx));
  const raced = await Promise.race([
    finished.then((output) => ({ kind: "done" as const, output })),
    suspendReady.promise.then((workflowSuspend) => ({ kind: "suspend" as const, workflowSuspend })),
  ]);
  if (raced.kind === "suspend" || suspended !== undefined) {
    void finished.catch(() => undefined);
    return { kind: "suspend", workflowSuspend: raced.kind === "suspend" ? raced.workflowSuspend : suspended! };
  }
  return raced;
}

function createSandboxTracker(
  sandbox: AgentSandbox,
  id: string,
  record: Pick<SandboxRecord, "session" | "running">,
) {
  let opening: Promise<OpenedSandbox> | undefined;
  return {
    async get() {
      opening ??= sandbox.open(id, record.session);
      return (await opening).sandbox;
    },
    async patch(): Promise<SandboxPatch | undefined> {
      if (opening === undefined) return undefined;
      const changes: SandboxPatch = {};
      const opened = await opening.catch(() => undefined);
      const session = opened?.record();
      if (opened && session?.generation !== record.session?.generation) changes.session = session;
      const idleTimeoutMs =
        opened === undefined || opened.running()
          ? sandbox.idleTimeoutMs(opened === undefined ? record.session : (session ?? null))
          : undefined;
      if (idleTimeoutMs !== record.running?.idleTimeoutMs) {
        changes.running = idleTimeoutMs === undefined ? null : { idleTimeoutMs };
      }
      return Object.keys(changes).length > 0 ? changes : undefined;
    },
    async close() {
      const opened = await opening?.catch(() => undefined);
      await opened?.close().catch(() => undefined);
    },
  };
}

export function createActivities(registry: AgentRegistry, options: ActivityOptions = {}) {
  async function childFor(name: string, binding?: ChildBinding): Promise<ChildBinding | undefined> {
    if (!isInternalAgent(name)) return undefined;
    const context = Context.current();
    const execution = context.info.workflowExecution;
    if (execution === undefined) throw ApplicationFailure.nonRetryable("A delegated agent needs a session binding.");
    const child = binding ?? await context.client.workflow.getHandle(execution.workflowId, execution.runId)
      .query<ChildBinding>(CHILD_BINDING_QUERY);
    if (child === undefined || !validChildBinding(child, execution.workflowId)) {
      throw ApplicationFailure.nonRetryable("Invalid delegated session binding.");
    }
    return child;
  }

  async function withHeartbeat<T>(
    run: (context: Context) => Promise<T>,
    options: { details?: () => unknown; enabled?: boolean; interval?: number } = {},
  ): Promise<T> {
    const context = Context.current();
    const timer = options.enabled === false
      ? undefined
      : setInterval(() => (options.details ? context.heartbeat(options.details()) : context.heartbeat()), options.interval ?? HEARTBEAT_INTERVAL_MS);
    try {
      return await run(context);
    } finally {
      clearInterval(timer);
    }
  }

  const artifactTarget = (idleMs: number) => {
    const context = Context.current();
    const delegated = isDelegatedWorkflowId(context.info.workflowExecution?.workflowId);
    return delegated
      ? toolArtifactTarget(options.toolArtifacts, context, Math.min(idleMs, TASK_IDLE_MS), 0)
      : toolArtifactTarget(options.toolArtifacts, context, idleMs);
  };

  async function agentFor(name: string, turn: TurnRef | undefined, binding?: ChildBinding, loaded?: LoadedAgent): Promise<LoadedAgent> {
    if (turn === undefined) return loaded ?? registry.get(name);
    const context = Context.current();
    const sessionId = context.info.workflowExecution?.workflowId ?? "";
    const child = await childFor(name, binding);
    return await registry.resolve(name, {
      ...(loaded !== undefined && { loaded: { name, agent: loaded } }),
      ...(child !== undefined && { child }),
      sessionId,
      turn,
      messages: () => context.client.workflow.getHandle(sessionId).query<ModelMessage[]>(MESSAGES_QUERY),
      abortSignal: context.cancellationSignal,
    });
  }

  const cacheProfile = (modelId: string, promptCache: AgentPromptCacheDefinition | undefined) => {
    try {
      return options.modelProfile?.(modelId, promptCache);
    } catch (error) {
      throw ApplicationFailure.nonRetryable(error instanceof Error ? error.message : String(error), "PromptCacheRefused");
    }
  };

  async function profileManifest(agent: LoadedAgent, name: string, turn: TurnRef | undefined, scoped?: Map<string, LoadedTool>): Promise<AgentManifest> {
    const loaded = await turnManifest(agent, name, turn, scoped);
    // The session carries Claude Code's transcript, and how much it can carry depends on this worker. The
    // activity's result is in the session's history, so a replay decides with the same size.
    const sized: AgentManifest =
      loaded.harness === "claude-code" && options.claudeTranscriptLimitBytes !== undefined
        ? { ...loaded, claudeTranscriptLimitBytes: options.claudeTranscriptLimitBytes }
        : loaded;
    const modelProfile = loaded.harness === undefined && loaded.modelCredential === undefined ? cacheProfile(loaded.model, agent.promptCache) : undefined;
    const profiled: AgentManifest = modelProfile === undefined ? sized : { ...sized, modelProfile };
    const keepsWarm =
      agent.keepWarm !== undefined && modelProfile?.anthropicCache !== undefined && options.keepsWarm?.(loaded.model) === true;
    const manifest: AgentManifest = keepsWarm ? { ...profiled, cacheKeepWarm: agent.keepWarm } : profiled;
    const { compaction } = manifest;
    if (compaction === undefined) return manifest;
    const separateSummary = compaction.model !== undefined && agent.dynamic !== undefined;
    if (options.contextWindow === undefined && !separateSummary) return manifest;
    const [contextWindow, summaryWindow] = await Promise.all([
      compaction.contextWindow ?? options.contextWindow?.(manifest.model),
      compaction.model === undefined ? undefined : options.contextWindow?.(compaction.model),
    ]);
    const summaryContextWindow = summaryWindow ?? (separateSummary ? UNKNOWN_WINDOW_THRESHOLD : undefined);
    return {
      ...manifest,
      compaction: {
        ...compaction,
        ...(contextWindow !== undefined && { contextWindow }),
        ...(summaryContextWindow !== undefined && { summaryContextWindow }),
      },
    };
  }

  type PagedSnapshotValue = "frame" | "recorded" | "offered";
  async function readDynamic<T>(
    snapshot: string, part: PagedSnapshotValue | "memos" | "messages" | "steps",
    cursor?: DynamicPageCursor,
  ): Promise<T> {
    const context = Context.current();
    const execution = context.info.workflowExecution;
    if (execution === undefined) throw new DynamicDefinitionError("Dynamic definitions require a workflow run.");
    let value: T | typeof DYNAMIC_SNAPSHOT_LIMIT;
    try {
      value = await context.client.workflow.getHandle(execution.workflowId, execution.runId)
        .query<T | typeof DYNAMIC_SNAPSHOT_LIMIT, [string, typeof part, DynamicPageCursor?]>(
          DYNAMIC_FRAME_QUERY, snapshot, part, ...(cursor === undefined ? [] : [cursor] as const),
        );
    } catch (error) {
      if (context.cancellationSignal.aborted) throw error;
      throw new Error(`Could not read the dynamic snapshot (${part}): ${error instanceof Error ? error.message : String(error)}`);
    }
    if (value === DYNAMIC_SNAPSHOT_LIMIT) throw new DynamicDefinitionError(DYNAMIC_SNAPSHOT_LIMIT);
    return value;
  }

  async function readDynamicPages<T>(
    snapshot: string, part: PagedSnapshotValue | "messages" | "steps", cursor?: DynamicPageCursor,
  ): Promise<T[]> {
    const chunks: string[] = [];
    do {
      const page = await readDynamic<DynamicPage>(snapshot, part, cursor);
      chunks.push(page.json);
      cursor = page.next;
    } while (cursor !== undefined);
    return JSON.parse(`[${chunks.join("")}]`) as T[];
  }

  async function readSnapshotValue<T>(snapshot: string, part: PagedSnapshotValue): Promise<T> {
    const value = await readDynamic<T | typeof DYNAMIC_SNAPSHOT_PAGED>(snapshot, part);
    if (value !== DYNAMIC_SNAPSHOT_PAGED) return value as T;
    const [restored] = await readDynamicPages<T>(snapshot, part, { index: 0, offset: 0 });
    return restored!;
  }

  type FrameHeader = Omit<DynamicFrame, "messages">;
  const readFrame = (snapshot: string) => readSnapshotValue<FrameHeader>(snapshot, "frame");

  function channelProjection(agent: LoadedAgent, frame: FrameHeader): DynamicChannel {
    const channel = frame.identity.channel;
    return projectDynamicChannel(
      channel === undefined ? undefined : agent.channels.get(channel.name),
      channel,
      frame.turn.schedule !== undefined,
    );
  }

  function hookChannelOf(agent: LoadedAgent, args: HookContextInput): DynamicChannel | null {
    if (args.channel === undefined && !args.scheduled) return null;
    return projectDynamicChannel(
      args.channel === undefined ? undefined : agent.channels.get(args.channel.name),
      args.channel,
      args.scheduled === true,
    );
  }

  function dynamicContext(name: string, sessionId: string, frame: FrameHeader, channel: DynamicChannel, snapshot: string) {
    let messages: Promise<ModelMessage[]> | undefined;
    return {
      session: {
        id: sessionId,
        agent: name,
        ...(frame.turn.parent !== undefined && { parent: frame.turn.parent }),
        name: sessionNameOfWorkflowId(sessionId, name),
        auth: { initiator: frame.identity.initiator, current: frame.identity.current },
      },
      channel,
      turn: { id: frame.turn.id, input: frame.input, status: "running" },
      now: new Date(frame.turn.now),
      stepNumber: frame.stepNumber,
      messages: async () => structuredClone(await (messages ??= readDynamicPages<ModelMessage>(snapshot, "messages"))),
    } satisfies Omit<DynamicContext, "memo" | "model">;
  }

  function failDynamic(error: unknown): never {
    if (error instanceof DynamicDefinitionError && !Context.current().cancellationSignal.aborted) {
      throw ApplicationFailure.nonRetryable(error.message, "DynamicDefinitionsError");
    }
    throw error;
  }

  async function resolveRegistry(
    name: string, frame: FrameHeader, dynamic: DynamicTurn, loaded: LoadedAgent, binding?: ChildBinding,
  ): Promise<LoadedAgent> {
    const child = await childFor(name, binding);
    return await registry.resolve(name, {
      ...(loaded !== undefined && { loaded: { name, agent: loaded } }),
      ...(child !== undefined && { child }),
      sessionId: dynamic.context.session.id,
      turn: frame.turn,
      messages: dynamic.context.messages,
      abortSignal: Context.current().cancellationSignal,
      dynamic,
    });
  }

  function referenceOf(
    tool: ToolManifest, agent: LoadedAgent, snapshotId: string, revision: string,
    memos?: ReturnType<typeof dynamicMemos>, recorded?: ToolOfferingReference,
  ): ToolOfferingReference {
    const source = agent.tools.get(tool.name)?.source ??
      (isManagedTaskTool(tool) ? `task:${tool.name}` : tool.connection ? `connection:${tool.name}` : tool.providerTool ? `provider:${tool.name}` : `memory:${tool.name}`);
    const { offering: _offering, ...declaration } = tool;
    const skills = source === "builtin:load_skill" ? agent.skills : undefined;
    const sourceDigest = recorded === undefined || recorded.sourceDigest !== undefined ? agent.toolSourceDigest?.(source) : undefined;
    const bundleDigest = recorded === undefined || recorded.bundleDigest !== undefined ? agent.toolBundleDigest?.(source) : undefined;
    const policyDigest = recorded === undefined || recorded.policyDigest !== undefined ? agent.approvalPolicyDigest : undefined;
    const executable = {
      ...(bundleDigest !== undefined && { bundleDigest }),
      ...(policyDigest !== undefined && { policyDigest }),
    };
    const isCatalog = source === `connection:${SEARCH_TOOL_NAME}` || source === `connection:${CALL_TOOL_NAME}`;
    const deferredEntries = isCatalog && agent.deferred.size > 0
      ? [...agent.deferred]
          .filter(([, entry]) => entry.source !== undefined)
          .map(([name, entry]) => ({
            name,
            description: entry.definition.description,
            inputSchema: entry.inputSchema,
            source: entry.source,
            sourceDigest: entry.source !== undefined ? agent.toolSourceDigest?.(entry.source) : undefined,
            bundleDigest: entry.source !== undefined ? agent.toolBundleDigest?.(entry.source) : undefined,
            memos: entry.source !== undefined ? memos?.forSource(entry.source) : undefined,
          }))
      : undefined;
    const dynamicConnectionMeta = isCatalog && agent.dynamicConnectionSources !== undefined
      ? {
          connections: agent.connections.map((connection) => ({
            connectionName: connection.connectionName,
            url: connection.url,
            description: connection.description,
            configDigest: connectionConfigFingerprint(connection),
            ...(connection.approval !== undefined && { approval: true }),
          })),
          memos: agent.dynamicConnectionSources.map((file) => [file, memos?.forSource(file)]),
        }
      : undefined;
    const delegation = agent.manifest.tasks?.dynamic && (tool.workflow === "agent" || tool.workflow === "program")
      ? agent.manifest.tasks.targets.filter((target) => tool.workflow === "program" || target.name === tool.name)
      : undefined;
    const deferredMeta =
      deferredEntries !== undefined && deferredEntries.length > 0
        ? dynamicConnectionMeta !== undefined
          ? { deferred: deferredEntries, dynamicConnections: dynamicConnectionMeta }
          : deferredEntries
        : dynamicConnectionMeta !== undefined
          ? { dynamicConnections: dynamicConnectionMeta }
          : undefined;
    return {
      snapshotId,
      revision,
      source,
      toolName: tool.name,
      ...(sourceDigest !== undefined && { sourceDigest }),
      ...executable,
      version: offeringVersion(
        declaration, source, memos?.forSource(source), sourceDigest, skills,
        bundleDigest === undefined && policyDigest === undefined ? undefined : executable,
        delegation ?? deferredMeta,
      ),
    };
  }

  // The key includes the workflow run because a turn ID can repeat after a reset.
  const offerings = new Map<string, { agent: LoadedAgent; manifest: AgentManifest }>();
  const offeringKey = (snapshot: string, revision: string) => {
    const info = Context.current().info;
    return JSON.stringify([info.namespace, info.workflowExecution?.workflowId, info.workflowExecution?.runId, snapshot, revision]);
  };

  function rememberOffering(snapshot: string, revision: string, agent: LoadedAgent, manifest: AgentManifest) {
    const key = offeringKey(snapshot, revision);
    offerings.delete(key);
    offerings.set(key, { agent, manifest });
    if (offerings.size > 64) offerings.delete(offerings.keys().next().value as string);
  }

  async function checkedOffering(args: RunToolInput): Promise<LoadedAgent> {
    const { connectionName } = args;
    if (connectionName) {
      const agent = await checkedOffering({ ...args, tool: CALL_TOOL_NAME, connectionName: undefined });
      if (agent.deferred.has(args.tool)) {
        throw ApplicationFailure.nonRetryable(
          `"${args.tool}" overlaps a deferred tool. Rename the "${connectionName}" connection.`, "ToolOfferingChanged",
        );
      }
      if (!args.tool.startsWith(`${connectionName}__`) ||
          !agent.manifest.tools.some((tool) => tool.protectedConnections?.includes(connectionName))) {
        throw ApplicationFailure.nonRetryable("The connection is no longer available.", "ToolOfferingChanged");
      }
      return agent;
    }
    if (args.deferredSource) {
      const agent = await checkedOffering({ ...args, tool: CALL_TOOL_NAME, deferredSource: undefined, outputMode: undefined });
      if (!agent.manifest.tools.some((tool) => tool.deferredTargets?.some((entry) =>
          entry.name === args.tool && entry.source === args.deferredSource && entry.outputMode === args.outputMode))) {
        throw ApplicationFailure.nonRetryable("The deferred tool is no longer available.", "ToolOfferingChanged");
      }
      return agent;
    }
    const ref = args.offering as ToolOfferingReference;
    const context = Context.current();
    const matches = (candidate: ToolOfferingReference | undefined) =>
      candidate !== undefined && candidate.toolName === args.tool && candidate.toolName === ref.toolName &&
      candidate.snapshotId === ref.snapshotId && candidate.definitionSnapshotId === ref.definitionSnapshotId &&
      candidate.scope === ref.scope && candidate.source === ref.source && candidate.sourceDigest === ref.sourceDigest &&
      candidate.bundleDigest === ref.bundleDigest && candidate.policyDigest === ref.policyDigest &&
      candidate.revision === ref.revision && candidate.version === ref.version;
    const mismatch = () => ApplicationFailure.nonRetryable(
      `The tool "${args.tool}" changed since it was offered, so the call didn't run. If the task still needs it, request it again.`,
      "ToolOfferingChanged",
    );
    try {
      const current = registry.get(args.agent);
      const revision = ref.scope === "turn" ? current.approvalRevision() : current.dynamic?.revision;
      const recorded = await readSnapshotValue<AgentManifest>(ref.snapshotId, "offered");
      const expected = recorded?.tools.find((tool) => tool.name === args.tool);
      if (!matches(expected?.offering) || expected?.outputMode !== args.outputMode) {
        throw mismatch();
      }
      // The old turn-scoped offers checked their whole deployment revision. For
      // newer offers, only an identical executable and policy can cross revisions.
      if (revision !== ref.revision &&
          (ref.bundleDigest === undefined && (ref.scope === "turn" || ref.sourceDigest === undefined) ||
            ref.policyDigest !== current.approvalPolicyDigest)) throw mismatch();
      if ((ref.sourceDigest !== undefined && current.toolSourceDigest?.(ref.source) !== ref.sourceDigest) ||
          (ref.bundleDigest !== undefined && current.toolBundleDigest?.(ref.source) !== ref.bundleDigest) ||
          (ref.policyDigest !== undefined && current.approvalPolicyDigest !== ref.policyDigest)) throw mismatch();
      const recordedTasks = recorded?.tasks?.dynamicModels ? recorded.tasks : undefined;
      if (recorded !== undefined && recordedTasks !== undefined && ref.source === "task:agent") {
        if (revision !== ref.revision || expected?.workflow !== "agent") throw mismatch();
        return { ...current, manifest: { ...current.manifest, tasks: recordedTasks, tools: recorded.tools } };
      }
      const definitionSnapshot = ref.definitionSnapshotId ?? ref.snapshotId;
      const cached = revision === ref.revision
        ? offerings.get(offeringKey(definitionSnapshot, ref.revision)) : undefined;
      const cachedTool = cached?.manifest.tools.find((tool) => tool.name === args.tool);
      if (cached && cachedTool?.offering?.version === ref.version && cachedTool.offering.source === ref.source &&
          cachedTool.outputMode === args.outputMode) return cached.agent;
      const verifyRestored = async (
        agent: LoadedAgent,
        frame: FrameHeader,
        toCandidate: (rebuilt: ToolManifest) => ToolOfferingReference | undefined,
      ): Promise<LoadedAgent> => {
        const scoped = ref.source.startsWith("memory:") ? await memoryTools(agent, args.agent, frame.turn) : new Map<string, LoadedTool>();
        const manifest = await turnManifest(agent, args.agent, frame.turn, scoped);
        const rebuilt = manifest.tools.find((tool) => tool.name === args.tool);
        if (!rebuilt || !matches(toCandidate(rebuilt))) throw mismatch();
        return {
          ...agent,
          tools: new Map([...agent.tools, ...scoped]),
          ...(recordedTasks !== undefined && { manifest: { ...agent.manifest, tasks: recordedTasks } }),
        };
      };
      if (ref.scope === "turn") {
        const frame = await readFrame(definitionSnapshot);
        // Legacy dynamic closures have no durable inputs to rebuild from after eviction.
        // Explicit dynamicDefinitions uses the recorded restoration path below.
        if (current.resolve !== undefined && current.tools.get(args.tool)?.source !== ref.source &&
            !(args.tool === CALL_TOOL_NAME && ref.source === `connection:${CALL_TOOL_NAME}`)) {
          throw mismatch();
        }
        const restored = recorded.sandbox && !current.sandbox ? { ...current, sandbox: current.dynamicToolSandbox?.() } : current;
        return await verifyRestored(restored, frame, (rebuilt) => ({
          ...referenceOf(rebuilt, restored, ref.snapshotId, ref.revision, undefined, ref),
          scope: "turn",
        }));
      }
      const descriptor = recorded.dynamicDefinitions;
      if (descriptor?.channel === undefined) throw new DynamicDefinitionError("The recorded offering has no channel projection.");
      const channel = descriptor.channel;
      const frame = await readFrame(definitionSnapshot);
      const sessionId = context.info.workflowExecution?.workflowId ?? "";
      const memos = dynamicMemos(sessionId, ref.revision, descriptor.memos, context.cancellationSignal, true);
      try {
        const agent = await new ActivityState(frame.sessionState ?? {}).run(() => resolveRegistry(args.agent, frame, {
          context: dynamicContext(args.agent, sessionId, frame, channel, definitionSnapshot),
          memo: memos.memo,
          log: registry.log,
          optedIn: true,
          restore: { source: ref.source, model: recorded.model, sandbox: recorded.sandbox },
        }, current));
        return await verifyRestored(agent, frame, (rebuilt) => {
          const restored = referenceOf(rebuilt, agent, ref.snapshotId, ref.revision, memos, ref);
          return { ...restored, ...(ref.definitionSnapshotId && { definitionSnapshotId: ref.definitionSnapshotId }) };
        });
      } finally {
        memos.close();
      }
    } catch (error) {
      if (!context.cancellationSignal.aborted) {
        if (error instanceof MissingOfferingMemoError) throw mismatch();
        // Keep offering lookup failures retryable through approval's policy error boundary.
        if (ref.scope === "turn" && !(error instanceof DynamicDefinitionError)) throw ApplicationFailure.fromError(error);
      }
      return failDynamic(error);
    }
  }

  async function resolveDynamic(
    name: string, fixed: LoadedAgent, snapshot: string, stage: "opening" | "step", historyBytes?: number, binding?: ChildBinding, clientTools?: boolean,
  ): Promise<AgentManifest> {
    const dynamic = fixed.dynamic;
    if (dynamic === undefined) {
      throw ApplicationFailure.nonRetryable("The agent no longer enables dynamic definitions.", "DynamicDefinitionsError");
    }
    const baseline = dynamic.perStep === true && stage === "opening";
    const context = Context.current();
    const sessionId = context.info.workflowExecution?.workflowId ?? "";
    try {
      const frame = await readFrame(snapshot);
      const channel = channelProjection(fixed, frame);
      const prior = () => readDynamic<DynamicMemoBank | undefined>(snapshot, "memos");
      const memos = dynamicMemos(sessionId, dynamic.revision, prior, context.cancellationSignal);
      try {
        const [agent, rawMemoryTools] = baseline
          ? [fixed, []]
          : await Promise.all([
              resolveRegistry(name, frame, {
                context: dynamicContext(name, sessionId, frame, channel, snapshot), memo: memos.memo, log: registry.log, optedIn: true,
              }, fixed, binding),
              resolveMemoryTools(fixed.memory, name, sessionId, frame.turn, context.cancellationSignal),
            ]);
        if (agent.dynamic?.revision !== undefined && agent.dynamic.revision !== dynamic.revision) {
          throw new Error("The agent was reloaded during definition resolution.");
        }
        const scoped = baseline ? new Map<string, LoadedTool>() : collectMemoryTools(agent, rawMemoryTools);
        const profiled = baseline ? fixed.manifest : await profileManifest(agent, name, frame.turn, scoped);
        const manifest: AgentManifest = {
          ...profiled,
          ...(clientTools && {
            clientToolCatalog: {
              deferred: [...agent.deferred.keys()],
              connectionPrefixes: agent.connections.map(({ connectionName }) => `${connectionName}__`),
              ...(agent.approval && { policyRevision: agent.approvalRevision() }),
            },
          }),
          tools: profiled.tools.map((tool) => ({
            ...tool,
            offering: referenceOf(tool, agent, snapshot, dynamic.revision, memos),
          })),
          dynamicDefinitions: {
            version: 1, ...dynamic, channel,
            ...(historyBytes !== undefined && { historyBytes }),
            ...(!baseline && { memos: memos.finish() }),
          },
        };
        if (stage === "opening") {
          assertJsonBudget(
            [manifest.dynamicDefinitions, manifest.tools.map(({ offering }) => offering)],
            DYNAMIC_RESULT_BYTES,
            "The opening dynamic metadata",
          );
        }
        rememberOffering(snapshot, dynamic.revision, { ...agent, tools: new Map([...agent.tools, ...scoped]) }, manifest);
        return manifest;
      } finally {
        memos.close();
      }
    } catch (error) {
      return failDynamic(error);
    }
  }

  const scopeContext = (agent: string, sessionId: string, turn: TurnRef | null): MemoryScopeContext => ({
    agent,
    session: { id: sessionId, auth: { current: turn?.auth ?? null } },
    channel: turn?.channel === undefined ? null : { name: turn.channel },
  });

  async function scopedSlots(
    memory: ReadonlyMap<string, MemoryDefinition>,
    name: string,
    sessionId: string,
    turn: TurnRef | null,
  ) {
    const slots = await Promise.all(
      [...memory].map(async ([slot, definition]) => {
        const scope = await resolveMemoryScope(slot, definition, scopeContext(name, sessionId, turn));
        return scope === null ? [] : [{ slot, definition, scope }];
      })
    );
    return slots.flat();
  }

  interface ResolvedMemorySlotTools {
    readonly slot: string;
    readonly definition: MemoryDefinition;
    readonly made: Awaited<ReturnType<NonNullable<MemoryDefinition["provider"]["tools"]>>> | undefined;
  }

  async function resolveMemoryTools(
    memory: ReadonlyMap<string, MemoryDefinition>,
    name: string,
    sessionId: string,
    turn: TurnRef,
    abortSignal: AbortSignal,
  ): Promise<ResolvedMemorySlotTools[]> {
    if (memory.size === 0) return [];
    const slots = await scopedSlots(memory, name, sessionId, turn);
    return await Promise.all(
      slots.map(async ({ slot, definition, scope }) => ({
        slot,
        definition,
        made: await definition.provider.tools?.({
          memory: { scope, slot },
          session: { id: sessionId, auth: { current: turn.auth } },
          channel: turn.channel === undefined ? null : { name: turn.channel },
          abortSignal,
        }),
      }))
    );
  }

  function collectMemoryTools(agent: LoadedAgent, resolved: readonly ResolvedMemorySlotTools[]): Map<string, LoadedTool> {
    if (resolved.length === 0) return new Map();
    const tools = new Map<string, LoadedTool>();
    const taken = new Set(agent.manifest.tools.map((tool) => tool.name));
    for (const { slot, definition, made } of resolved) {
      for (const [qualified, tool] of qualifyMemoryTools(slot, definition, made)) {
        if (taken.has(qualified) || tools.has(qualified)) {
          const Failure = agent.dynamic === undefined ? Error : DynamicDefinitionError;
          throw new Failure(`Memory slot "${slot}" has a tool "${qualified}", and the agent already has a tool of that name.`);
        }
        checkApprovalDefinition(tool.approval, qualified);
        if (tool.approval !== undefined && agent.manifest.harness === "claude-code") {
          throw new Error(`${qualified}: tool approval requires the native harness.`);
        }
        checkEndsTurn(tool, qualified, agent.manifest.harness);
        tools.set(qualified, { definition: tool, schema: toSchema(tool.inputSchema) });
      }
    }
    return tools;
  }

  /**
   * The tools of an agent's memory slots for one turn, by qualified name. eve asks a provider for its tools
   * on each turn, with the turn's scope, and again after a restart. So does each activity here.
   */
  async function memoryTools(agent: LoadedAgent, name: string, turn: TurnRef): Promise<Map<string, LoadedTool>> {
    if (agent.memory.size === 0) return new Map();
    const context = Context.current();
    const sessionId = context.info.workflowExecution?.workflowId ?? "";
    return collectMemoryTools(agent, await resolveMemoryTools(agent.memory, name, sessionId, turn, context.cancellationSignal));
  }

  async function turnManifest(
    agent: LoadedAgent, name: string, turn: TurnRef | undefined, scoped?: Map<string, LoadedTool>,
  ): Promise<AgentManifest> {
    if (turn === undefined || agent.memory.size === 0) return agent.manifest;
    const tools = scoped ?? await memoryTools(agent, name, turn);
    const added = await Promise.all(
      [...tools].map(async ([toolName, tool]) => {
        const { $schema: _dialect, ...inputSchema } = (await tool.schema.jsonSchema) as Record<string, unknown>;
        const endsTurn = endsTurnMode(tool.definition, agent.specialist === undefined && agent.dynamicSpecialist === undefined);
        return {
          name: toolName,
          description: endsTurnDescription(tool.definition.description, endsTurn === true),
          inputSchema,
          timeout: tool.definition.timeout ?? "5 minutes",
          retries: tool.definition.retries ?? 0,
          ...(tool.definition.approval !== undefined && { approval: true as const }),
          ...(tool.definition.execute !== undefined && tool.definition.readOnly === true && { readOnly: true as const }),
          ...(endsTurn && { endsTurn }),
          ...activityLabelOf(tool.definition),
          ...(tool.definition.toModelOutput && { outputMode: "views-v1" as const }),
        };
      })
    );
    return { ...agent.manifest, tools: [...agent.manifest.tools, ...added] };
  }

  function schedulesOf(agent: string): OccurrenceHost {
    const context = Context.current();
    return occurrenceHost({ registry, client: context.client, taskQueue: context.info.taskQueue }, agent);
  }

  const scheduleHost = (agent: string): ScheduleHost => schedulesOf(agent).host;

  const permanent = (error: unknown): unknown =>
    error instanceof PermanentScheduleError ? ApplicationFailure.nonRetryable(error.message, error.name) : error;

  function toolSession(
    sessionId: string,
    session: ToolSessionRef | undefined,
    fallbackTurnId: string,
    authOverride?: SessionAuthContext | null,
  ) {
    return {
      id: sessionId,
      ...(session?.parent !== undefined && { parent: session.parent }),
      turn: { id: session?.turnId ?? fallbackTurnId, sequence: session?.turnSequence ?? 0 },
      auth: {
        current: authOverride !== undefined ? authOverride : (session?.auth ?? null),
        initiator: session?.initiator ?? null,
        ...(session?.steeredBy && { steeredBy: session.steeredBy }),
        ...(session?.steeredByUnidentified && { steeredByUnidentified: true as const }),
      },
    };
  }

  function toolChannelTo(
    args: RunToolInput,
    agent: LoadedAgent,
    caller: SessionAuthContext | null,
    safeOutput: (value: unknown) => boolean,
  ): ToolContext["to"] {
    const context = Context.current();
    const delegated = isInternalAgent(args.agent) || isDelegatedWorkflowId(context.info.workflowExecution?.workflowId) ||
      args.session?.parent !== undefined || args.turn?.parent !== undefined;
    const current = structuredClone(caller);
    const sendTo = channelTo({ registry, client: context.client, taskQueue: context.info.taskQueue }, agent);
    const to: ToolContext["to"] = (channel, target) => {
      if (delegated) throw new Error("ctx.to() isn't available in a delegated session. Send from a tool on the root agent.");
      const checkStep = () => {
        if (args.workflowTool && contextScopeValue(workflowToolStep) !== to) {
          throw new Error("Call ctx.to() inside ctx.step() in a workflow tool.");
        }
      };
      checkStep();
      return {
        async send(message, options) {
          checkStep();
          context.cancellationSignal.throwIfAborted();
          const { auth } = options;
          if (auth !== null && (!auth || !sameSubscriptionCaller(current, auth))) {
            throw new Error("ctx.to() requires the current caller's auth or null.");
          }
          if (!safeOutput({ message, target, options })) throw new Error("A channel handoff cannot contain a credential.");
          return await context.client.withAbortSignal(context.cancellationSignal, () =>
            contextStorage.run(new ContextContainer(), () =>
              sendTo(channel, target).send(message, { ...options, auth: auth === null ? null : structuredClone(current) }),
            ),
          );
        },
      };
    };
    return to;
  }

  function toolStepContext(args: RunToolInput, agent: LoadedAgent): Pick<ToolContext, "messages" | "channel"> {
    let messages: Promise<ModelMessage[]> | undefined;
    const snapshot = args.stepSnapshotId;
    return {
      async messages() {
        if (snapshot === undefined) return [];
        messages ??= readDynamicPages<ModelMessage>(snapshot, "messages").then((items) =>
          items.filter(({ role }) => role !== "system"),
        );
        return structuredClone(await messages);
      },
      get channel() {
        if (args.channel === null) throw new Error("The tool's channel state exceeds the 32 KiB input limit.");
        return projectDynamicChannel(
          args.channel === undefined ? undefined : agent.channels.get(args.channel.name),
          args.channel,
          args.turn?.schedule !== undefined,
        );
      },
    };
  }

  function approvalSession(args: RunToolInput) {
    return toolSession(Context.current().info.workflowExecution?.workflowId ?? "", args.session, args.turn?.id ?? "");
  }

  function fingerprint(args: RunToolInput, value: unknown): string {
    const json = plainJson(value, "Validated approval input");
    assertJsonBudget(json, APPROVAL_INPUT_BYTES, "Approval input");
    return digest(JSON.stringify([args.session?.turnId ?? args.turn?.id, args.callId, args.tool, args.offering, json,
      ...(args.connectionOperation ? [args.connectionName, args.connectionOperation.version] : []),
      ...(args.clientDeclaration === undefined ? [] : [args.clientDeclaration]),
      ...(args.programAgent === undefined ? [] : [args.programAgent.target]),
    ]));
  }

  function requireOffering(args: RunToolInput): void {
    if (!args.offering) throw ApplicationFailure.nonRetryable("The tool has no recorded approval offering.", "ApprovalUnavailable");
  }

  function approvalContext(args: RunToolInput, input: unknown): ApprovalContext<unknown> {
    return {
      callId: args.callId,
      toolName: args.programAgent?.target ?? args.tool,
      toolInput: structuredClone(input),
      ...(args.connectionOperation?.annotations && { toolAnnotations: structuredClone(args.connectionOperation.annotations) }),
      session: approvalSession(args),
      abortSignal: Context.current().cancellationSignal,
    };
  }

  function programJson(output: unknown) {
    let value: string | undefined;
    try {
      value = JSON.stringify(output ?? null);
    } catch {
    }
    if (value === undefined) throw ApplicationFailure.nonRetryable("Tool output must be JSON-serializable.", "InvalidToolOutput");
    if (Buffer.byteLength(value) > PROGRAM_LIMITS.hostValue) {
      throw ApplicationFailure.nonRetryable("Host output exceeds 16 KiB.", "ProgramHostOutputLimit");
    }
    return JSON.parse(value) as import("ai").JSONValue;
  }

  async function validatedProgramOutput(output: unknown, definition: Pick<ToolDefinition, "outputSchema">) {
    if (definition.outputSchema === undefined) return programJson(output);
    const schema = toSchema(definition.outputSchema);
    const validate = schema.validate;
    if (validate !== undefined) {
      const result = await validate(output);
      if (result.success) return programJson(result.value);
    } else {
      const validator = fromJSONSchema(await schema.jsonSchema as Parameters<typeof fromJSONSchema>[0]);
      if ((await validator.safeParseAsync(output)).success) return programJson(output);
    }
    throw ApplicationFailure.nonRetryable("InvalidToolOutput: the result does not match the tool's output schema.", "InvalidToolOutput");
  }

  async function validatedApprovalInput(tool: LoadedTool, input: unknown, clientTool?: ToolManifest) {
    const clientInput = clientTool === undefined ? undefined : clientToolValue(clientTool.inputSchema, input, "Client tool input").value;
    if (tool.schema.validate) {
      const validated = await tool.schema.validate(input);
      if (!validated.success) throw new Error("The proposed tool input is invalid.");
      return clientTool === undefined ? plainJson(validated.value, "Validated approval input")
        : clientToolValue(clientTool.inputSchema, validated.value, "Validated client tool input").value;
    }
    if (clientTool !== undefined) return clientInput!;
    const json = plainJson(input, "Approval input");
    const schema = fromJSONSchema(await tool.schema.jsonSchema as Parameters<typeof fromJSONSchema>[0]);
    if (!(await schema.safeParseAsync(json)).success) {
      throw ApplicationFailure.nonRetryable("The proposed tool input is invalid.", "InvalidToolInput");
    }
    return json;
  }

  function verifyApproval(args: RunToolInput, value: unknown, agent: LoadedAgent, tool: LoadedTool): void {
    if (args.approval === undefined) {
      if ((!agent.approval && !agent.rootApproval || isTaskRead(tool.definition)) && !tool.definition.approval) return;
      throw ApplicationFailure.nonRetryable("The tool requires an approval check before execution.", "ApprovalUnavailable");
    }
    if (args.approval.fingerprint !== fingerprint(args, value)) {
      throw ApplicationFailure.nonRetryable("The validated tool input changed after approval.", "ToolOfferingChanged");
    }

  }

  function safePolicyFailure(error: unknown): never {
    if (Context.current().cancellationSignal.aborted) throw error;
    throw ApplicationFailure.nonRetryable("The tool approval policy could not be evaluated.", "ApprovalPolicyError");
  }

  async function evaluateEndsTurn(predicate: ToolDefinition["endsTurn"], output: unknown, args: RunToolInput) {
    if (typeof predicate !== "function") return false;
    try {
      return (await predicate(output)) === true;
    } catch {
      log.warn("endsTurn threw. Continuing the turn.", { tool: args.tool, callId: args.callId });
      return false;
    }
  }

  async function resolveTool(args: RunToolInput, agent: LoadedAgent): Promise<LoadedTool | undefined> {
    return args.deferredSource ? agent.deferred.get(args.tool) :
      agent.tools.get(args.tool) ??
      (args.turn === undefined || args.offering !== undefined ? undefined : (await memoryTools(agent, args.agent, args.turn)).get(args.tool));
  }

  async function execute(
    args: RunToolInput,
    sandboxed?: { record: SandboxRecord; session: string }
  ): Promise<SandboxToolResult> {
    let agent: LoadedAgent;
    try {
      if (args.programTool) requireOffering(args);
      agent = args.offering === undefined ? await agentFor(args.agent, args.turn) : await checkedOffering(args);
    } catch (error) {
      if (args.inlineAuthPhase !== undefined && error instanceof ApplicationFailure && error.type === "ToolOfferingChanged") {
        return { error: error.message };
      }
      throw error;
    }
    // The offering has already verified the current declaration. Bind the callback to the recorded revision.
    const revision = args.offering?.revision ?? agent.authRevision;
    if (args.inlineAuthPhase !== undefined && args.inlineAuthPhase.request.revision !== revision) {
      return { error: "The tool definition changed during sign-in. Request the tool again to start a new authorization." };
    }
    const tool = await resolveTool(args, agent);
    if (!tool) throw ApplicationFailure.nonRetryable(`Agent "${args.agent}" has no tool "${args.tool}".`);

    const executeTool = tool.definition.execute;
    if (executeTool === undefined) throw ApplicationFailure.nonRetryable("This tool must be completed by a client.", "ClientToolUnavailable");
    if (isAuthoredWorkflowTool(tool.definition) && args.workflowTool === undefined) {
      throw ApplicationFailure.nonRetryable(
        "This workflow tool requires a worker that supports durable workflow tool execution.",
        "WorkflowToolUnsupported",
      );
    }

    const checked = tool.schema.validate ? await tool.schema.validate(args.input) : undefined;
    if (checked && !checked.success) {
      throw ApplicationFailure.nonRetryable(`Invalid input for ${args.tool}: ${checked.error.message}`);
    }

    const value = checked ? checked.value : args.deferredSource ? await validatedApprovalInput(tool, args.input) : args.input;
    if (args.approval || agent.approval || agent.rootApproval || tool.definition.approval) {
      try {
        if (args.approval !== undefined) requireOffering(args);
        verifyApproval(args, value, agent, tool);
      } catch (error) {
        if (error instanceof ApplicationFailure) throw error;
        safePolicyFailure(error);
      }
    }
    const context = Context.current();
    const sessionId = context.info.workflowExecution?.workflowId ?? "";
    const session = args.session ?? {
      turnId: args.turn?.id ?? "",
      turnSequence: 0,
      auth: args.turn?.auth ?? null,
      initiator: null,
    };
    const authorization = inlineToolAuthorization({
      agent: args.agent, tool: args.tool, callId: args.callId, revision: revision ?? "",
      caller: {
        sessionId, turnId: session.turnId, auth: session.auth,
        steeredBy: session.steeredBy, steeredByUnidentified: session.steeredByUnidentified,
      },
      interactive: revision !== undefined,
      claude: agent.manifest.harness === "claude-code",
      publicUrl: process.env[PUBLIC_URL_ENV] || registry.publicUrl,
      phase: args.inlineAuthPhase,
    });
    const tracker = sandboxed && agent.sandbox
      ? createSandboxTracker(agent.sandbox, sandboxed.session, sandboxed.record)
      : undefined;
    const getSandbox = async () => {
      if (!tracker) {
        throw new Error(`Agent "${args.agent}" has no sandbox. Add a sandbox.ts file to its directory.`);
      }
      return await tracker.get();
    };

    const container = new ContextContainer();
    setScheduleCaller(container, {
      host: scheduleHost(args.agent),
      sessionId,
      turn: args.turn,
      auth: session.auth,
      initiator: session.initiator,
      steeredBy: session.steeredBy,
      steeredByUnidentified: session.steeredByUnidentified,
    });
    if (sandboxed) {
      container.set(SandboxKey, { get: getSandbox });
    }

    const patch = async (): Promise<SandboxPatch | undefined> => await tracker?.patch();
    const state = args.sessionState === undefined ? undefined : new ActivityState(args.sessionState);
    let committingState = false;
    const stateChange = async () => {
      if (state === undefined || context.cancellationSignal.aborted) return undefined;
      committingState = true;
      try {
        const change = await state.finish(args.stateOperation, 0, authorization.safeOutput);
        committingState = false;
        return change;
      } catch (error) {
        throw authorization.redactError(error);
      }
    };

    // Temporal delivers cancellation with the reply to a heartbeat. Calls
    // scheduled before unsandboxed tools gained a heartbeat keep their old cadence.
    try {
      return await withHeartbeat(async () => {
        const run = () => contextStorage.run(container, () => withModelCall(async (): Promise<SandboxToolResult> => {
          const step = toolStepContext(args, agent);
          const baseCtx: ToolContext = {
            messages: step.messages,
            get channel() { return step.channel; },
            agent: args.agent,
            sessionId,
            session: toolSession(sessionId, session, session.turnId),
            ...(args.approval?.responder && { approval: { responder: args.approval.responder } }),
            callId: args.callId,
            toolName: args.tool,
            abortSignal: context.cancellationSignal,
            getSandbox,
            getToken: authorization.getToken,
            requireAuth: authorization.requireAuth,
            to: toolChannelTo(args, agent, session.auth, authorization.safeOutput),
          };
          const definition = tool.definition;
          const label = toolLabels(definition, value, authorization.safeOutput, args.startLabel);
          const progress = args.programTool
            ? undefined
            : callProgress(args.callId, context.cancellationSignal, (message) => log.warn(message, { tool: args.tool }));
          let rawOutput: unknown;
          try {
            if (isAuthoredWorkflowTool(definition)) {
              const outcome = await runWorkflowToolExecution(
                definition, value, baseCtx, args.workflowTool!.entries, context.cancellationSignal,
              );
              if (outcome.kind === "suspend") return { workflowSuspend: outcome.workflowSuspend };
              rawOutput = outcome.output;
            } else {
              rawOutput = await toolOutputOf(
                (executeTool as (input: unknown, ctx: ToolContext) => unknown).call(definition, value, baseCtx),
                (update) => {
                  if (!authorization.safeOutput(update)) {
                    throw new Error("The tool put a credential in a progress update. Yield a status without it instead.");
                  }
                  progress?.publish(update, label("delta", update));
                },
              );
            }
          } finally {
            await progress?.close();
          }
          const auth = await authorization.interrupted();
          if (auth.error !== undefined || auth.inlineAuth?.request || auth.inlineAuth?.started) return auth;
          if (!authorization.safeOutput(rawOutput)) {
            return { ...auth, error: "The tool returned a credential in its result. Return data fetched with the credential instead." };
          }
          const output = args.programTool ? await validatedProgramOutput(rawOutput, tool.definition) : rawOutput;
          if (args.programTool && !authorization.safeOutput(output)) {
            return { ...auth, error: "The tool returned a credential in its result. Return data fetched with the credential instead." };
          }
          const decision = args.conditionalEndsTurn
            ? { endsTurn: await evaluateEndsTurn(definition.endsTurn, rawOutput, args) }
            : undefined;
          const completed = context.cancellationSignal.aborted ? undefined : label("complete", output);
          const presentation = completed === undefined ? {} : { label: completed };
          if (args.outputMode !== "views-v1") return { ...auth, ...decision, ...presentation, output: output ?? null };
          const target = await artifactTarget(msToNumber(agent.manifest.sessionTimeout));
          const views = await withToolMedia(target !== undefined, () =>
            projectStoredToolResult(tool.definition, output, {
              callId: args.callId,
              toolName: args.tool,
              getSandbox: async () => (sandboxed ? await getSandbox() : undefined),
            }, { target, signal: context.cancellationSignal, allowProjection: authorization.safeOutput })
          );
          return { ...auth, ...decision, ...presentation, views };
        }));
        const result = await (state === undefined ? run() : state.run(run));
        const change = result.error === undefined && result.workflowSuspend === undefined &&
            !result.inlineAuth?.request && !result.inlineAuth?.started &&
            result.inlineAuth?.signedIn?.ok !== false ? await stateChange() : undefined;
        return { ...result, sandbox: await patch(), ...(change !== undefined && { stateChange: change }) };
      }, { enabled: Boolean(context.info.heartbeatTimeoutMs) });
    } catch (error) {
      if (committingState) throw error;
      // A sandboxed call that a cancel stopped still reports what it changed in the sandbox. The cancel can be for
      // the turn alone, and the session then goes on with the sandbox.
      const stopped = sandboxed !== undefined && context.cancellationSignal.aborted;
      const auth = context.cancellationSignal.aborted ? {} : await authorization.interrupted();
      if (auth.error !== undefined || auth.inlineAuth?.request || auth.inlineAuth?.started) {
        return { ...auth, sandbox: await patch() };
      }
      const safe = authorization.redactError(error);
      if (!stopped && (!sandboxed || !tool.builtin) && auth.inlineAuth === undefined) {
        const failure = ApplicationFailure.fromError(safe);
        const attempts = context.info.retryPolicy?.maximumAttempts ?? ((tool.definition.retries ?? 0) + 1);
        if (args.stateOperation !== undefined && !failure.nonRetryable &&
            (attempts === 0 || context.info.attempt < attempts)) throw safe;
        const change = await stateChange();
        if (change === undefined) throw safe;
        throw ApplicationFailure.create({
          message: failure.message,
          type: STATE_TOOL_FAILURE,
          nonRetryable: failure.nonRetryable ?? undefined,
          nextRetryDelay: failure.nextRetryDelay ?? undefined,
          category: failure.category ?? undefined,
          details: [change],
        });
      }
      const change = auth.inlineAuth?.signedIn?.ok === false ? undefined : await stateChange();
      return {
        ...auth, error: safe instanceof Error ? safe.message : String(safe), sandbox: await patch(),
        ...(change !== undefined && { stateChange: change }),
      };
    } finally {
      await tracker?.close();
    }
  }

  const sandboxOf = (agent: string, state: SandboxSessionState | null) => {
    const loaded = registry.get(agent);
    return loaded.sandbox ?? (state?.providerName === "default" ? loaded.dynamicToolSandbox?.() : undefined);
  };

  const channelOf = (agent: string, channel: string) => {
    const definition = registry.get(agent).channels.get(channel);
    if (!definition) throw ApplicationFailure.nonRetryable(`Agent "${agent}" has no channel "${channel}".`);
    return definition;
  };

  async function loadAgent(name: string, turn?: TurnRef | "reply", snapshot?: string, historyBytes?: number, options?: true | ChildBinding, state?: StateSnapshot, stateOperation?: number): Promise<AgentManifest> {
    const child = options === true ? undefined : options;
    const clientTools = options === true;
    if (isInternalAgent(name)) {
      const workflowId = Context.current().info.workflowExecution?.workflowId ?? "";
      if (child === undefined || !validChildBinding(child, workflowId)) {
        throw ApplicationFailure.nonRetryable("This agent is available only as a delegated session.");
      }
    }
    const withTaskBudget = (agent: AgentManifest): AgentManifest =>
      agent.tasks === undefined || historyBytes === undefined ? agent :
        { ...agent, tasks: { ...agent.tasks, historyBytes } };
    const fixed = registry.get(name);
    if (turn === "reply") return fixed.manifest;
    const durableState = fixed.resolve !== undefined && fixed.dynamic === undefined ? undefined : state;
    return await withActivityState(durableState, stateOperation, async () => {
      const catalogFor = (loaded: LoadedAgent) => clientTools ? {
        deferred: [...loaded.deferred.keys()],
        connectionPrefixes: loaded.connections.map(({ connectionName }) => `${connectionName}__`),
        ...(loaded.approval && { policyRevision: loaded.approvalRevision() }),
      } : undefined;
      if (fixed.dynamic === undefined || turn === undefined || snapshot === undefined) {
        const [agent, rawMemoryTools] = await Promise.all([
          agentFor(name, turn, child, fixed),
          turn === undefined || fixed.memory.size === 0
            ? Promise.resolve(undefined)
            : (() => {
                const context = Context.current();
                const sessionId = context.info.workflowExecution?.workflowId ?? "";
                return resolveMemoryTools(fixed.memory, name, sessionId, turn, context.cancellationSignal);
              })(),
        ]);
        const scoped = rawMemoryTools === undefined ? undefined : collectMemoryTools(agent, rawMemoryTools);
        const profile = withTaskBudget(await profileManifest(agent, name, turn, scoped));
        const clientToolCatalog = catalogFor(agent);
        const manifest = clientToolCatalog === undefined ? profile : { ...profile, clientToolCatalog };
        const toolProgram = manifest.tools.some(({ program }) => program?.tools === true);
        if (snapshot === undefined || turn === undefined ||
            (!toolProgram && !manifest.approval && !manifest.tools.some((tool) => tool.approval || tool.clientOutputSchema))) return manifest;
        const revision = fixed.approvalRevision();
        const tools = manifest.tools.map((tool) => {
          if (!(toolProgram && callableInProgram(tool)) &&
              (approvalExempt(tool) || tool.providerTool || (!manifest.approval && !tool.approval && !tool.clientOutputSchema))) return tool;
          return { ...tool, offering: { ...referenceOf(tool, agent, snapshot, revision), scope: "turn" as const } };
        });
        const offered = { ...manifest, tools };
        rememberOffering(snapshot, revision, { ...agent, tools: new Map([...agent.tools, ...(scoped ?? [])]) }, offered);
        return offered;
      }
      return await withHeartbeat(async () => {
        return withTaskBudget(await resolveDynamic(name, fixed, snapshot, "opening", historyBytes, child, clientTools));
      });
    });
  }

  return {
    async invokeCredentialedModel(input: CredentialedModelCall): Promise<CredentialedModelAttempt> {
      return await withHeartbeat(async (context) => {
        let configured: LoadedAgent | undefined;
        try {
          const fixed = registry.get(input.agent);
          const dynamic = fixed.dynamic;
          if (dynamic === undefined) {
            configured = await agentFor(input.agent, input.turn, undefined, fixed);
          } else {
            const key = offeringKey(input.snapshot, dynamic.revision);
            if (!offerings.has(key)) {
              const stage = input.snapshot.endsWith(":opening") ? "opening" : "step";
              await resolveDynamic(input.agent, fixed, input.snapshot, stage);
            }
            configured = offerings.get(key)?.agent;
          }
        } catch {
          context.cancellationSignal.throwIfAborted();
        }
        const credential = configured?.manifest.modelCredential;
        if (configured?.credentialedModel === undefined || credential?.revision !== input.credential.revision ||
            credential.name !== input.credential.name || configured.manifest.model !== input.modelId) {
          return { failure: { code: "MODEL_CREDENTIAL_FAILED", message: "The model definition changed during this turn." } };
        }
        if (options.wrapCredentialedModel === undefined) {
          return { failure: { code: "MODEL_CREDENTIAL_FAILED", message: "This worker cannot run credentialed models." } };
        }
        return await callCredentialedModel(
          input, configured.credentialedModel, options.wrapCredentialedModel, process.env[PUBLIC_URL_ENV] || registry.publicUrl,
        );
      }, { interval: MODEL_HEARTBEAT_INTERVAL_MS,
        ...(input.counted !== undefined && { details: () => Context.current().info.heartbeatDetails }),
      });
    },
    async runWorkflowProgramStep(input: ProgramStepInput) {
      const { runWorkflowProgramStep } = await import("./execution/code-mode/sandbox.js");
      return runWorkflowProgramStep(input, Context.current().cancellationSignal);
    },

    async receiveFromChannel({ agent, sessionState, stateOperation, ...args }: ReceiveFromChannelInput) {
      return await withActivityState(sessionState, stateOperation, () => receiveDelivery(channelOf(agent, args.channel.name), args));
    },

    async prepareSubscription(input: PrepareSubscriptionInput) {
      return await prepareChannelSubscription(registry.get(input.agent).channels, input);
    },

    async commitSubscription({ prepared, ...registration }: CommitSubscriptionInput) {
      const context = Context.current();
      const { agent, channelName, event, input, ttlMs } = prepared;
      try {
        return await context.client.withAbortSignal(context.cancellationSignal, () =>
          registerChannelSubscription(context.client, { agent, channelName, event, input, ttlMs, ...registration })
        );
      } catch (error) {
        const failure = error instanceof WorkflowUpdateFailedError ? error.cause : undefined;
        const rejected = error instanceof SubscriptionCapacityError || (failure instanceof ApplicationFailure &&
          (failure.type === SUBSCRIPTION_INVALID_REQUEST || failure.type === SUBSCRIPTION_DEADLINE_EXPIRED));
        if (rejected) {
          // A previous attempt may have committed before its reply was lost.
          const type = context.info.attempt === 1 ? SUBSCRIPTION_REGISTRATION_REJECTED : undefined;
          throw ApplicationFailure.nonRetryable(failure?.message ?? (error as Error).message, type);
        }
        throw error;
      }
    },

    async stopSubscription({ value, ...caller }: {
      value: unknown;
      sessionId: string;
      firstExecutionRunId: string;
      auth: SessionAuthContext | null;
      deadlineAt: number;
    }): Promise<string> {
      const id = parseSubscriptionStop(value);
      const context = Context.current();
      const result = await context.client.withAbortSignal(context.cancellationSignal, () =>
        stopChannelSubscription(context.client, { ...caller, id, reason: "caller" })
      );
      if (!result.stopped) throw ApplicationFailure.nonRetryable("Unknown subscription for this caller.");
      return id;
    },

    async deliverSubscriptionEvent({ route, binding, occurrence, deadlineAt }: DeliverSubscriptionEventInput):
      Promise<DeliverSubscriptionEventResult> {
      let agent: LoadedAgent;
      try {
        agent = registry.get(route.agent);
      } catch {
        return "retire";
      }
      const onEvent = agent.channels.get(route.channelName)?.experimental?.subscriptions?.onEvent;
      if (onEvent === undefined) return "retire";
      if (deadlineAt <= Date.now()) return "filtered";
      let text: string | null;
      try {
        text = await onEvent({
          auth: binding.auth, sessionId: binding.sessionId,
          event: { id: occurrence.id, name: route.event, data: occurrence.data },
          subscription: { id: binding.watchId, channelName: route.channelName, event: route.event, input: route.input },
        });
      } catch (error) {
        if (error instanceof Error && "code" in error && error.code === SUBSCRIPTION_REVOKED_ERROR) return "retire";
        return "retryable";
      }
      if (text === null) return "filtered";
      if (typeof text !== "string" || text === "") {
        log.warn("Channel onEvent must return a nonempty string or null.", { agent: route.agent, channel: route.channelName });
        return "filtered";
      }
      const delivery: SessionSubscriptionDelivery = {
        watchId: binding.watchId, firstExecutionRunId: binding.firstExecutionRunId,
        idempotencyKey: deliveryIdempotencyKey(binding.watchId, occurrence.id), deadlineAt,
        channelName: route.channelName, eventName: route.event, occurrenceId: occurrence.id, text, auth: binding.auth,
      };
      if (Buffer.byteLength(JSON.stringify(delivery)) > SESSION_QUEUE_MAX_BYTES) {
        log.warn("Channel onEvent produced a subscription delivery larger than the session queue.", {
          agent: route.agent, channel: route.channelName,
        });
        return "filtered";
      }
      const now = Date.now();
      if (deadlineAt <= now) return "filtered";
      const { client } = Context.current();
      try {
        const handle = client.workflow.getHandle(binding.sessionId, undefined, { firstExecutionRunId: binding.firstExecutionRunId });
        return await client.connection.withDeadline(Math.min(deadlineAt, now + 25_000), () =>
          handle.executeUpdate<SessionSubscriptionAdmissionResult, [SessionSubscriptionDelivery]>(DELIVER_EVENT_UPDATE, {
            args: [delivery],
          })
        );
      } catch (error) {
        if (error instanceof WorkflowNotFoundError) return "retire";
        const failure = error instanceof WorkflowUpdateFailedError ? error.cause : undefined;
        if (failure instanceof ApplicationFailure) {
          switch (failure.type) {
            case SUBSCRIPTION_LINEAGE_MISMATCH_ERROR:
            case SUBSCRIPTION_REVOKED_ERROR:
              return "retire";
            case SUBSCRIPTION_QUEUE_FULL_ERROR:
            case SUBSCRIPTION_CAPACITY_ERROR:
              return "retryable";
          }
          if (failure.nonRetryable) return "filtered";
        }
        return "retryable";
      }
    },

    async retireSessionSubscriptions(input: Parameters<typeof retireSubscriptions>[1]): Promise<void> {
      await retireSubscriptions(Context.current().client, input);
    },

    /** Heartbeat the last delivered stream position so an Activity retry resumes without posting twice. */
    async deliverToChannel({ agent, sessionState, stateOperation, ...args }: DeliverToChannelInput): Promise<SegmentResult & { stateChange?: StateChange }> {
      const context = Context.current();
      const definition = channelOf(agent, args.channel.name);
      const reached = context.info.heartbeatDetails as (SegmentCheckpoint & { stateChange?: StateChange; stateSnapshot?: StateSnapshot }) | undefined;
      const input: SegmentInput =
        reached === undefined
          ? args
          : {
              ...args,
              channel: { ...args.channel, state: reached.state, tables: reached.tables, offset: reached.offset },
              ...(reached.begun && { begins: undefined }),
            };
      let latest = reached;
      return await withActivityState(reached?.stateSnapshot ?? sessionState, stateOperation, (state) => withHeartbeat(
        () =>
          Promise.race([
            deliverSegment(
              definition,
              input,
              readSessionStream(
                context.client, args.sessionId, [EVENTS_TOPIC, MODEL_TOPIC], input.channel.offset, context.cancellationSignal,
              ),
              async (checkpoint, streaming) => {
                let saved;
                if (stateOperation !== undefined && state !== undefined) {
                  if (state.commitDue(streaming)) await state.finish(stateOperation, checkpoint.offset);
                  saved = state.checkpoint();
                  if (saved === undefined) return;
                }
                latest = { ...checkpoint, ...saved };
                context.heartbeat(latest);
              }
            ),
            context.cancelled,
          ]),
        { details: () => latest },
      ), reached?.stateChange);
    },

    async runConnectionTool(args: RunConnectionToolInput): Promise<ConnectionToolResult> {
      return await withHeartbeat(async (context) => {
        const sessionId = context.info.workflowExecution?.workflowId ?? "";
        if (args.programTool || args.connectionName) requireOffering(args);
        const agent = args.offering === undefined ? await agentFor(args.agent, args.turn) : await checkedOffering(args);
        if (args.deferredSchedule && !agent.manifest.tools.some((tool) => tool.name === CALL_TOOL_NAME &&
            tool.deferredScheduleTargets?.some((entry) => entry.name === catalogCallName(args.input) && !entry.ambiguous))) {
          throw ApplicationFailure.nonRetryable(
            "The deferred schedule tool is no longer available. Search the catalog and request it again.",
            "ToolOfferingChanged",
          );
        }
        if ((agent.approval || agent.rootApproval) && args.tool === CALL_TOOL_NAME &&
            !agent.connections.some(({ connectionName }) => connectionName === catalogCallName(args.input))) {
          throw ApplicationFailure.nonRetryable("Approval is unavailable for a deferred connection or tool call.", "ApprovalUnavailable");
        }
        const checkOperation: CatalogCall["checkOperation"] = (connection, tool) => {
          if (!args.connectionName) {
            if (connection.approval || agent.approval || agent.rootApproval) throw new Error("Connection approval is required.");
            return;
          }
          if (connection.connectionName !== args.connectionName || args.tool !== `${connection.connectionName}__${tool.name}`) {
            throw new Error("The connection tool changed before execution.");
          }
          const version = digest(JSON.stringify([connection.url, agent.approvalRevision(), tool, args.auth]));
          if (args.inspect) {
            const operation = { version, annotations: tool.annotations };
            assertJsonBudget(operation, 16 * 1024, "Connection tool metadata");
            return operation;
          }
          if (args.connectionOperation?.version !== version || !args.approval ||
              args.approval.fingerprint !== fingerprint(args, args.input)) {
            throw new Error("The approved operation changed. Request a new call and approval.");
          }
        };
        const result = await callConnection(
          agent.connections,
          {
            agentRevision: agent.authRevision,
            sessionId, turnId: args.turnId, auth: args.auth,
            steeredBy: args.session?.steeredBy, steeredByUnidentified: args.session?.steeredByUnidentified,
          },
          {
            ...(args.connectionName
              ? { tool: CALL_TOOL_NAME, input: { name: args.tool, input: args.input } }
              : { tool: args.tool, input: args.input }),
            ...(args.completed !== undefined && { completed: args.completed }),
          },
          {
            callId: args.callId,
            abortSignal: context.cancellationSignal,
            checkOperation,
            ...(args.connectionName !== undefined && { refreshMetadata: true }),
          },
          {
            ...(args.tool === SEARCH_TOOL_NAME && !isInternalAgent(args.agent) && args.session?.parent === undefined && {
              subscriptions: subscriptionSources(agent.channels),
            }),
            deferred: {
              tools: [...agent.deferred].map(([name, tool]) => ({
                name,
                description: endsTurnDescription(tool.definition.description, tool.definition.endsTurn === true && args.session?.parent === undefined && !isInternalAgent(args.agent)),
                inputSchema: tool.inputSchema,
              })),
              async call(name, input) {
                const tool = agent.deferred.get(name) as NonNullable<ReturnType<typeof agent.deferred.get>>;
                if (isAuthoredWorkflowTool(tool.definition) || tool.definition.approval || agent.approval || agent.rootApproval) {
                  throw new Error("This deferred tool requires a worker with native catalog dispatch.");
                }
                const checked = tool.schema.validate ? await tool.schema.validate(input) : undefined;
                if (checked && !checked.success) throw new Error(`Invalid input for ${name}: ${checked.error.message}`);
                const authorization = inlineToolAuthorization({
                  agent: args.agent, tool: name, callId: args.callId, revision: agent.authRevision ?? "",
                  caller: {
                    sessionId, turnId: args.turnId, auth: args.auth,
                    steeredBy: args.session?.steeredBy, steeredByUnidentified: args.session?.steeredByUnidentified,
                  },
                  interactive: false,
                  claude: agent.manifest.harness === "claude-code",
                });
                try {
                  const step = toolStepContext(args, agent);
                  const output = await toolOutputOf(tool.definition.execute(checked ? checked.value : input, {
                    messages: step.messages,
                    get channel() { return step.channel; },
                    agent: args.agent,
                    sessionId,
                    session: toolSession(sessionId, args.session, args.turnId, args.auth),
                    callId: args.callId,
                    toolName: name,
                    abortSignal: context.cancellationSignal,
                    getSandbox: () => Promise.reject(new Error("A deferred tool has no sandbox.")),
                    getToken: authorization.getToken,
                    requireAuth: authorization.requireAuth,
                    to: toolChannelTo(args, agent, args.auth, authorization.safeOutput),
                  }));
                  const auth = await authorization.interrupted();
                  if (auth.error !== undefined) throw new Error(auth.error);
                  if (!authorization.safeOutput(output)) throw new Error("The tool returned a credential in its result.");
                  if (args.programTool) {
                    const validated = await validatedProgramOutput(output, tool.definition);
                    if (!authorization.safeOutput(validated)) throw new Error("The tool returned a credential in its result.");
                    return validated;
                  }
                  if (tool.definition.toModelOutput !== undefined) {
                    const projected = await tool.definition.toModelOutput(output, {
                      callId: args.callId,
                      toolName: name,
                      getSandbox: async () => undefined,
                      defaultModelOutput: defaultToolModelOutput,
                    });
                    const flattened = flattenToolModelOutput(projected);
                    if (!authorization.safeOutput(flattened)) throw new Error("The tool returned a credential in its result.");
                    return flattened;
                  }
                  return output;
                } catch (error) {
                  throw authorization.redactError(error);
                }
              },
            },
            prepare: (container) => {
              if (args.connectionName !== undefined || args.approval !== undefined) {
                container.set(ConnectionApprovalActiveKey, true);
              }
              setScheduleCaller(container, {
                host: scheduleHost(args.agent),
                sessionId,
                turn: args.turn,
                auth: args.auth,
                initiator: args.session?.initiator ?? null,
                steeredBy: args.session?.steeredBy,
                steeredByUnidentified: args.session?.steeredByUnidentified,
              });
            },
          }
        );
        if (args.programTool && result.error === undefined && result.signIn === undefined) {
          try {
            return { ...result, output: programJson(result.output) };
          } catch (error) {
            return { ...result, output: undefined, error: error instanceof Error ? error.message : String(error) };
          }
        }
        return result;
      });
    },

    async startSignIn(args: StartSignInInput): Promise<StartedSignIn> {
      const agent = args.offering !== undefined
        ? await checkedOffering({
            agent: args.agent,
            tool: args.offering.toolName,
            input: {},
            callId: args.attemptId,
            turn: args.turn,
            offering: args.offering,
          })
        : await agentFor(args.agent, args.turn);
      const connection = agent.connections.find((candidate) => candidate.connectionName === args.connection);
      if (!connection) {
        throw ApplicationFailure.nonRetryable(`Agent "${args.agent}" has no connection "${args.connection}".`);
      }
      const sessionId = Context.current().info.workflowExecution?.workflowId ?? "";
      return await startConnectionSignIn(
        connection,
        { sessionId, turnId: args.turnId, auth: args.auth },
        { attemptId: args.attemptId, nonce: args.nonce, publicUrl: process.env[PUBLIC_URL_ENV] || registry.publicUrl }
      );
    },

    async loadAgent(name: string, turn?: TurnRef | "reply", snapshot?: string, historyBytes?: number, options?: true | ChildBinding, state?: StateSnapshot, stateOperation?: number): Promise<AgentManifest> {
      return { ...await loadAgent(name, turn, snapshot, historyBytes, options, state, stateOperation), sessionStateProtocol: "update-v1" };
    },

    async evaluateSessionUsage(name: string, revision: string, usage: { total: TokenUsage; window: TokenUsage }): Promise<boolean> {
      const agent = registry.get(name);
      const policy = agent.manifest.sessionUsage;
      if (!policy || policy.revision !== revision || !agent.sessionUsageLimit) {
        throw ApplicationFailure.nonRetryable("The authored session usage limit changed during the turn. Send a new message to retry.");
      }
      const exceeded = agent.sessionUsageLimit.limit(usage);
      if (typeof exceeded !== "boolean") {
        throw ApplicationFailure.nonRetryable("limits.sessionUsage must return a boolean.");
      }
      return exceeded;
    },

    async resolveModelStep(
      name: string, _revision: string, snapshot: string, previous: string, needsReply = false, state?: StateSnapshot, stateOperation?: number,
    ): Promise<PreparedModelStep> {
      return await withActivityState(state, stateOperation, () => withHeartbeat(async (context) => {
        try {
          const fixed = registry.get(name);
          const recorded = await readSnapshotValue<AgentManifest>(previous, "recorded");
          const resolved = recorded.dynamicDefinitions?.perStep === true;
          const next = resolved && fixed.dynamic !== undefined ? await resolveDynamic(name, fixed, snapshot, "step") : recorded;
          const delta = next !== recorded ? stepDelta(recorded, next) : undefined;
          let directive;
          if (fixed.prepareStep !== undefined) {
            const frame = await readFrame(snapshot);
            const sessionId = context.info.workflowExecution?.workflowId ?? "";
            const channel = (resolved ? next.dynamicDefinitions?.channel : undefined) ?? channelProjection(fixed, frame);
            const author = dynamicContext(name, sessionId, frame, channel, snapshot);
            const steps = await readDynamicPages<ModelStepSummary>(snapshot, "steps");
            const tools = next.tools.map(({ name }) => name);
            if (needsReply) tools.push(REPLY_TOOL_NAME);
            directive = readStepPreparation(await fixed.prepareStep({
              ...author,
              model: {
                id: next.model,
                reasoning: next.reasoning,
                maxOutputTokens: next.maxOutputTokens,
                modelContextWindowTokens: next.compaction?.contextWindow,
                modelOptions: {
                  providerOptions: next.providerOptions,
                  ...(next.experimentalCacheAwareWaits && { experimentalCacheAwareWaits: true }),
                  ...(next.modelProfile?.anthropicCache !== undefined && {
                    promptCache: { anthropic: { ttl: next.modelProfile.anthropicCache.ttl } },
                  }),
                },
              },
              steps,
              tools,
              abortSignal: context.cancellationSignal,
            }), tools, needsReply ? REPLY_TOOL_NAME : undefined);
          }
          const revision = fixed.dynamic?.revision;
          const result = {
            ...(delta !== undefined && { delta }),
            ...(delta === undefined && revision !== undefined && revision !== recorded.dynamicDefinitions?.revision && { revision }),
            ...(directive !== undefined && { directive }),
          };
          assertJsonBudget(result, DYNAMIC_RESULT_BYTES, "The recorded model step");
          return result;
        } catch (error) {
          return failDynamic(error);
        }
      }));
    },

    async stopModelStep(name: string, _revision: string, snapshot: string, state?: StateSnapshot, stateOperation?: number): Promise<boolean | { stop: boolean; stateChange?: StateChange }> {
      const result = await withActivityState(state, stateOperation, () => withHeartbeat(async (context) => {
        try {
          const fixed = registry.get(name);
          if (fixed.stopWhen === undefined) return { stop: false };
          const steps = await readDynamicPages<ModelStepSummary>(snapshot, "steps");
          const stop = await fixed.stopWhen({ steps, abortSignal: context.cancellationSignal });
          if (typeof stop !== "boolean") throw new DynamicDefinitionError("stopWhen must return a boolean.");
          return { stop };
        } catch (error) {
          return failDynamic(error);
        }
      }));
      return result.stateChange === undefined ? result.stop : result;
    },

    async recallMemory({ agent: name, turn, sequence, input }: RecallMemoryInput): Promise<ModelMessage[]> {
      const context = Context.current();
      const sessionId = context.info.workflowExecution?.workflowId ?? "";
      const fixed = registry.get(name);
      const slots = await scopedSlots(fixed.memory, name, sessionId, turn);
      const recalled = await Promise.all(
        slots.map(async ({ slot, definition, scope }) => {
          const messages: RecalledMessage[] = readRecall(
            slot,
            await definition.provider.recall["turn.started"]({
              memory: { scope, slot },
              messages: input,
              operationId: memoryOperationId(sessionId, turn.id, "turn.started", slot),
              abortSignal: context.cancellationSignal,
              session: { id: sessionId, auth: { current: turn.auth } },
              turn: { id: turn.id, sequence, input },
            })
          );
          return messages.length === 0 ? [] : [recalledMessage(slot, messages)];
        })
      );
      return recalled.flat();
    },

    async captureMemory({ agent: name, phase, turn, sequence, input, messages, compaction, step }: CaptureMemoryInput): Promise<void> {
      const context = Context.current();
      const sessionId = context.info.workflowExecution?.workflowId ?? "";
      const fixed = registry.get(name);
      const slots = await scopedSlots(fixed.memory, name, sessionId, turn);
      await Promise.all(
        slots.map(async ({ slot, definition, scope }) => {
          // The workflow sends a turn with "turn.completed" and a compaction with "compaction.requested".
          const capture = definition.provider.capture?.[phase] as MemoryCaptureHandler<MemoryOperationContext> | undefined;
          if (capture === undefined) return;
          await capture({
            memory: { scope, slot },
            messages,
            operationId: memoryOperationId(sessionId, turn?.id ?? null, phase, slot, step),
            abortSignal: context.cancellationSignal,
            session: { id: sessionId, auth: { current: turn?.auth ?? null } },
            turn: turn === null ? null : { id: turn.id, sequence, input },
            ...(compaction !== undefined && { compaction }),
          });
        })
      );
    },

    async evaluateToolApproval(
      args: RunToolInput, memory: ApprovalMemory, pending: readonly string[], recheck = false
    ): Promise<EvaluatedApproval> {
      if (args.clientDeclaration === undefined) requireOffering(args);
      const memoryKey = approvalMemoryKey(args);
      return await withHeartbeat(async () => {
        try {
          if (args.clientDeclaration !== undefined) {
            const agent = registry.get(args.agent);
            if (agent.approvalRevision() !== args.clientDeclaration.policyRevision) {
              throw ApplicationFailure.nonRetryable("The agent's approval policy changed since the tool was offered.", "ToolOfferingChanged");
            }
            const input = clientToolValue(args.clientDeclaration.inputSchema, args.input, "Client tool input").value;
            const result = await evaluateApproval(agent.approval, undefined, approvalContext(args, input), { memory, memoryKey, pending, recheck });
            return { ...result, input, fingerprint: fingerprint(args, input) };
          }
          const agent = await checkedOffering(args);
          if (args.connectionName) {
            const owner = agent.connections.find((entry) => entry.connectionName === args.connectionName);
            if (!owner || !args.connectionOperation) throw new Error("The connection tool is unavailable.");
            const input = plainJson(args.input, "Connection input");
            const checked = fingerprint(args, input);
            const policies = [agent.rootApproval, agent.approval].filter((entry) => entry !== undefined);
            const result = await evaluateApproval(policies, owner.approval, approvalContext(args, input), {
              memory, memoryKey, pending, recheck,
            });
            return { ...result, input, fingerprint: checked };
          }
          if (args.tool === CALL_TOOL_NAME) {
            throw ApplicationFailure.nonRetryable("Approval is unavailable for a deferred connection or tool call.", "ApprovalUnavailable");
          }
          const tool = args.deferredSource ? agent.deferred.get(args.tool) : agent.tools.get(args.tool);
          const capability = agent.manifest.tools.find(({ name }) => name === args.tool);
          if (args.programAgent !== undefined) {
            const { target, input: proposed } = args.programAgent;
            if (capability?.workflow !== "program" || !agent.manifest.tasks?.targets.some(({ name }) => name === target)) {
              throw new Error("The program's subagent is unavailable.");
            }
            const input = plainJson(proposed, "Program delegation input");
            const result = await evaluateApproval(agent.approval, undefined, approvalContext(args, input), { memory, memoryKey, pending, recheck });
            return { ...result, input, fingerprint: fingerprint(args, input) };
          }
          if (tool === undefined && capability?.workflow !== "agent") throw new Error("The tool is unavailable.");
          const clientTool = args.clientTool ? agent.manifest.tools.find(({ name }) => name === args.tool) : undefined;
          if (args.clientTool && clientTool?.clientOutputSchema === undefined) throw new Error("The client tool is unavailable.");
          const input = tool === undefined ? plainJson(args.input, "Delegated input") :
            await validatedApprovalInput(tool, args.input, clientTool);
          if (tool === undefined && !(await fromJSONSchema(agentModelValidationSchema(capability!.inputSchema)).safeParseAsync(input)).success) {
            throw new Error("The proposed delegation input is invalid.");
          }
          const checked = fingerprint(args, input);
          const policies = [agent.rootApproval, agent.approval].filter((policy) => policy !== undefined);
          const result = await evaluateApproval(policies, tool?.definition.approval, approvalContext(args, input), {
            memory, memoryKey, pending, recheck, agentDenyOnly: capability?.workflow === "program",
          });
          const startLabel = args.projectStartLabel && !recheck && tool
            ? new ActivityState(args.sessionState ?? {}).run(() => toolLabels(tool.definition, input)("start")) : undefined;
          return { ...result, input, fingerprint: checked, ...(startLabel !== undefined && { startLabel }) };
        } catch (error) {
          if (error instanceof ApplicationFailure) throw error;
          safePolicyFailure(error);
        }
      });
    },

    async authorizeToolApproval(
      args: RunToolInput, interactionId: string, expectedInput: string, response: ApprovalResponse
    ): Promise<ApprovalResponseDecision> {
      requireOffering(args);
      const agent = await checkedOffering(args);
      const tool = args.deferredSource ? agent.deferred.get(args.tool) : agent.tools.get(args.tool);
      const policy: Approval<any> | undefined = args.connectionName
        ? agent.connections.find((entry) => entry.connectionName === args.connectionName)?.approval
        : tool?.definition.approval;
      if (typeof policy !== "object" || policy.response === undefined) {
        return { status: "rejected", reason: "The approval response policy is unavailable." };
      }
      try {
        const clientTool = args.clientTool ? agent.manifest.tools.find(({ name }) => name === args.tool) : undefined;
        if (args.clientTool && clientTool?.clientOutputSchema === undefined) throw new Error("The client tool is unavailable.");
        const toolInput = args.connectionName ? plainJson(args.input, "Connection input") :
          await validatedApprovalInput(tool!, args.input, clientTool);
        if (expectedInput !== fingerprint(args, toolInput)) {
          return { status: "rejected", reason: "The proposed tool input changed." };
        }
        const { id, turn, auth } = approvalSession(args);
        const result = await policy.response({
          request: { interactionId, callId: args.callId, toolName: args.tool, toolInput, principal: auth.current },
          response,
          session: { id, turn, initiator: auth.initiator },
        });
        if (result.status === "allowed") return { status: "allowed" };
        if (result.status === "rejected" && typeof result.reason === "string") {
          return { status: "rejected", reason: result.reason.slice(0, 1024) };
        }
        throw new Error("Invalid response policy result.");
      } catch (error) {
        safePolicyFailure(error);
      }
    },

    async archiveToolResult(output: unknown, idleMs: number) {
      const target = await artifactTarget(idleMs);
      return target ? await archiveToolClientResult(output, target) : undefined;
    },

    async leaseToolArtifacts(idleMs: number, operation: "extend" | "close"): Promise<void> {
      const target = await artifactTarget(idleMs);
      if (target) await updateToolArtifactLease(target, operation);
    },

    async closeDelegatedArtifactLease(workflowId: string, firstRunId: string, expiresAt: number): Promise<void> {
      const storage = options.toolArtifacts;
      if (storage === undefined) return;
      const { namespace } = Context.current().info;
      await updateToolArtifactLease({
        store: storage.store,
        scope: artifactScope(storage.project, namespace, workflowId, firstRunId),
        expiresAt,
      }, "close");
    },

    async releaseConversationMedia(handles: string[]): Promise<void> {
      const target = await artifactTarget(0);
      if (target) await releaseToolArtifactMedia(target, handles);
    },

    async resolveToolStartLabel(args: RunToolInput): Promise<string | undefined> {
      const agent = args.offering === undefined ? await agentFor(args.agent, args.turn) : await checkedOffering(args);
      const tool = await resolveTool(args, agent);
      if (tool === undefined) return;
      const checked = tool.schema.validate ? await tool.schema.validate(args.input) : undefined;
      if (checked && !checked.success) return;
      const value = checked ? checked.value : args.deferredSource ? await validatedApprovalInput(tool, args.input) : args.input;
      return new ActivityState(args.sessionState ?? {}).run(() => toolLabels(tool.definition, value)("start"));
    },

    async runTool(args: RunToolInput): Promise<unknown> {
      const result = await execute(args);
      if (args.workflowTool !== undefined || args.conditionalEndsTurn) return result;
      if (args.inlineAuthMode === "v2") return { ...result, inlineAuthResult: "v2" };
      if (args.inlineAuthMode === "v1") return result;
      if (args.inlineAuthPhase !== undefined) return result;
      if (result.error !== undefined) throw ApplicationFailure.nonRetryable(result.error);
      if (result.inlineAuth?.request !== undefined) {
        throw ApplicationFailure.nonRetryable(
          "The tool needs authorization.", INLINE_SIGN_IN_REQUIRED, result.inlineAuth.request,
        );
      }
      const output = result.views ?? result.output;
      const runId = args.stateReadRunId ?? Context.current().info.workflowExecution?.runId;
      if (runId !== undefined && args.stateOperation !== undefined &&
          (result.stateChange !== undefined || stateReadResult(output, runId, args.stateOperation))) {
        return {
          teveStateRead: `${runId}:${args.stateOperation}`,
          output,
          ...(result.stateChange !== undefined && { stateChange: result.stateChange }),
        } satisfies StateReadResult;
      }
      return output;
    },

    async runClaudeCodeTurn(args: ClaudeTurnInput): Promise<ClaudeTurnResult> {
      const manifest = args.recordedManifest ?? await turnManifest(await agentFor(args.agent, args.turn), args.agent, args.turn);
      const artifacts = await artifactTarget(msToNumber(manifest.sessionTimeout));
      if (options.toolArtifacts !== undefined && artifacts === undefined) {
        throw ApplicationFailure.retryable("teve could not resolve the session's tool artifact store. The turn starts again.");
      }
      return await runClaudeTurn(args, {
        manifest,
        ...(options.claudeSdk !== undefined && { sdk: options.claudeSdk }),
        ...(options.claudeCredentials !== undefined && { credentials: options.claudeCredentials }),
        ...(artifacts !== undefined && { artifacts }),
      });
    },

    async runSandboxTool({ sandbox, sandboxSession, ...args }: RunSandboxToolInput): Promise<SandboxToolResult> {
      return await execute(args, { record: sandbox, session: sandboxSession });
    },

    async stopIdleSandbox(args: StopIdleSandboxInput): Promise<void> {
      try {
        await sandboxOf(args.agent, args.session)?.stopIdle(args.sandboxSession, args.session);
      } catch (error) {
        log.warn("teve could not stop an idle session's sandbox. The provider's own timeout still applies.", {
          error: error instanceof Error ? error.message : String(error),
        });
      }
    },

    async dispatchScheduleOccurrence({ agent, ...input }: ScheduleOccurrenceActivityInput): Promise<{ sessionIds: string[] }> {
      try {
        return { sessionIds: await dispatchOccurrence(schedulesOf(agent), input) };
      } catch (error) {
        throw permanent(error);
      }
    },

    async runFixedSchedule({ agent, ...run }: FixedScheduleRun & { agent: string }): Promise<{ sessionIds: string[] }> {
      try {
        return { sessionIds: await dispatchFixedSchedule(schedulesOf(agent), run) };
      } catch (error) {
        throw permanent(error);
      }
    },

    async failScheduleOccurrence({ agent, ...input }: ScheduleOccurrenceActivityInput & { reason: string }): Promise<void> {
      await reportOccurrenceFailure(registry.get(agent), input);
    },

    /**
     * Return after admission. Retrying this Activity must reuse the message ID so the recipient executes it
     * once.
     */
    async sendToSession({ agent, workflowId, message }: SendToSessionInput): Promise<void> {
      const context = Context.current();
      await context.client.workflow.startUpdateWithStart<Workflow, TurnOutcome, [MessageInput]>(MESSAGE_UPDATE, {
        args: [message],
        updateId: message.id,
        waitForStage: "ACCEPTED",
        startWorkflowOperation: new WithStartWorkflowOperation(SESSION_WORKFLOW, {
          workflowId,
          taskQueue: context.info.taskQueue,
          args: [{ agent } satisfies SessionInput],
          workflowIdConflictPolicy: "USE_EXISTING",
        }),
      });
    },

    ...delegatedActivities(registry, checkedOffering),
    ...remoteActivities(registry, checkedOffering),

    async endSandbox(args: EndSandboxInput): Promise<void> {
      await sandboxOf(args.agent, args.session)?.end(args.sandboxSession, args.session, args.reason);
    },

    async runHookLines(args: HookLinesInput & { sessionState?: StateSnapshot; stateOperation?: number }): Promise<HookLinesResult & { stateChange?: StateChange }> {
      return await withActivityState(args.sessionState, args.stateOperation, () => withHeartbeat(async (context) => {
        const loaded = registry.get(args.agent);
        const sessionId = context.info.workflowExecution?.workflowId ?? "";
        const sandbox = loaded.sandbox;
        const channel = hookChannelOf(loaded, args);
        const run = (getSandbox?: ToolContext["getSandbox"]) => runHookLinesSegment(
          loaded.hooks, sessionId, channel, args, context.cancellationSignal, getSandbox,
        );
        if (args.kind !== "opening" || !args.sandbox || !sandbox) return await run();
        const opening = args.sandbox;
        const tracker = createSandboxTracker(sandbox, opening.id, opening);
        try {
          const result = await run(tracker.get);
          const key = opening.project;
          const project = key !== undefined && key === loaded.manifest.hooks?.project ? loaded.projectInstructions : undefined;
          const content = project && !context.cancellationSignal.aborted && !result.error && !result.end && !result.cancel
            ? await readProjectInstructions(project, {
                session: {
                  id: sessionId,
                  agent: args.agent,
                  ...(args.parent !== undefined && { parent: args.parent }),
                  name: sessionNameOfWorkflowId(sessionId, args.agent),
                  auth: args.auth,
                },
                channel,
                turn: { id: args.turnId, status: "running" },
                now: new Date(args.now),
                model: { id: args.model },
                getSandbox: tracker.get,
              }, context.cancellationSignal)
            : undefined;
          const sandboxPatch = await tracker.patch();
          return {
            ...result,
            ...(sandboxPatch && { sandbox: sandboxPatch }),
            ...(content !== undefined && key && { project: { key, content } }),
          };
        } finally {
          await tracker.close();
        }
      }));
    },

    async runTurnHooks(args: HookTurnInput & { sessionState?: StateSnapshot; stateOperation?: number }): Promise<HookTurnResult & { stateChange?: StateChange }> {
      const context = Context.current();
      const loaded = registry.get(args.agent);
      const sessionId = context.info.workflowExecution?.workflowId ?? "";
      const prior = context.info.heartbeatDetails as (HookCheckpoint & { stateChange?: StateChange; stateSnapshot?: StateSnapshot }) | undefined;
      const startOffset = prior?.cursor.offset ?? args.cursor.offset;
      const subscription = readSessionStream(
        context.client,
        sessionId,
        [EVENTS_TOPIC, MODEL_TOPIC],
        startOffset,
        context.cancellationSignal,
      );
      let latest = prior;
      try {
        return await withActivityState(prior?.stateSnapshot ?? args.sessionState, args.stateOperation, (state) => withHeartbeat(
          () =>
            Promise.race([
              runTurnHooksSegment(loaded.hooks, sessionId, hookChannelOf(loaded, args), args, subscription, {
                abortSignal: context.cancellationSignal,
                prior,
                onAction: async (action) => {
                  await context.client.workflow
                    .getHandle(sessionId)
                    .signal(HOOK_ACTION_SIGNAL, action)
                    .catch(() => undefined);
                },
                checkpoint: async (checkpoint, streaming) => {
                  let saved;
                  if (args.stateOperation !== undefined && state !== undefined) {
                    if (state.commitDue(streaming)) await state.finish(args.stateOperation, checkpoint.cursor.offset);
                    saved = state.checkpoint();
                    if (saved === undefined) return;
                  }
                  latest = { ...checkpoint, ...saved };
                  context.heartbeat(latest);
                },
              }),
              context.cancelled,
            ]),
          { details: () => latest },
        ), prior?.stateChange);
      } finally {
        void subscription.return(undefined);
      }
    },
  };
}

export type TeveActivities = ReturnType<typeof createActivities>;
