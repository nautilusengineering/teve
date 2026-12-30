import type { StateChange, StateSnapshot } from "./session-state.js";
import type { SessionUsageError, SessionUsagePolicy, TokenUsage } from "./session-budget.js";
import type { InteractionCarry } from "./interactions.js";
import type { Scope } from "./vendor/eve/protocol/session-events/envelope.js";
import type { CallRequestedData, CallSettledData, CallStartedData } from "./vendor/eve/protocol/session-events/families/call.js";
import type { DataEmittedData } from "./vendor/eve/protocol/session-events/families/data.js";
import type { InteractionSettledData } from "./vendor/eve/protocol/session-events/families/interaction.js";
import type { ResponseAdmittedData, ResponseSettledData, ResponseSubmittedData } from "./vendor/eve/protocol/session-events/families/response.js";
import type { TurnPausedData } from "./vendor/eve/protocol/session-events/families/turn.js";
import type { TaskCarry } from "./execution/tasks/table.js";
import type { ProgramOptions } from "./execution/code-mode/tool.js";
import type { ChildBinding, ParentSession, TaskCatalog, TaskEvent } from "./execution/tasks/types.js";
import type { ToolArtifact, ToolMediaPart } from "./tool-media-ref.js";
import type { MessagePart } from "./vendor/eve/shared/message-content.js";
import type { DynamicChannel, ModelReasoning, StepPreparation } from "./define.js";
import type { HookCursor, HookManifest } from "./hooks/types.js";
import type { MemorySlotManifest } from "./memory.js";
import type { Duration } from "@temporalio/common";
import type { WorkflowStreamState } from "@temporalio/workflow-streams/workflow";
import type { JSONValue, ModelMessage } from "ai";
import type { ChannelInput, ChannelRecord } from "./channels/deliver.js";
import type { SessionAuthContext } from "./channels/shims/channel.js";
import type { CompactionSettings, CompactionStage, CompactionState } from "./compaction.js";
import type { KeepWarmSettings } from "./keep-warm.js";
import type { ModelCacheProfile, ModelProviderOptions } from "./prompt-cache.js";
import type { ToolQuestion } from "./sandbox/shims/tools.js";
import type { SessionSchedule } from "./vendor/eve/context/session-schedule.js";
import type { ScheduleExpression } from "./vendor/eve/schedules/subscription.js";
import type { SessionHistoryMessage } from "./vendor/eve/shared/session-history.js";
import type { WebSearchSelection } from "./vendor/eve/shared/web-search.js";
import type { SandboxRunning, SandboxSessionState } from "./vendor/eve/sandbox/state.js";
import type { CarriedSessionSubscriptions } from "./subscriptions/types.js";
export { DELIVER_EVENT_UPDATE, STOP_SUBSCRIPTION_TOOL_NAME, SUBSCRIBE_TOOL_NAME, SUBSCRIPTION_ROUTE_WORKFLOW, } from "./subscriptions/types.js";
export declare const SESSION_WORKFLOW = "agentSession";
export declare const OCCURRENCE_WORKFLOW = "scheduleOccurrence";
export declare const FIXED_SCHEDULE_WORKFLOW = "fixedSchedule";
/** Older clients send a message with this signal. `sendMessage` uses `MESSAGE_UPDATE`. */
export declare const MESSAGE_SIGNAL = "message";
export declare const MESSAGE_UPDATE = "sendMessage";
export declare const REPLY_UPDATE = "postReply";
export declare const ANSWER_UPDATE = "answerQuestion";
export declare const RESPOND_UPDATE = "respond";
export declare const PENDING_INTERACTIONS_QUERY = "pendingInteractions";
export declare const CLAIM_TOOL_UPDATE = "claimTool";
export declare const SUBMIT_TOOL_RESULT_UPDATE = "submitToolResult";
export declare const CANCEL_UPDATE = "cancelTurn";
export declare const CLEAR_UPDATE = "clearSession";
export declare const EMIT_DATA_UPDATE = "emitData";
export declare const COMPACT_UPDATE = "compactSession";
export declare const WITHDRAW_UPDATE = "withdrawMessage";
export declare const SIGN_IN_UPDATE = "completeSignIn";
export declare const MESSAGES_QUERY = "messages";
export declare const SANDBOX_STATE_QUERY = "sandboxState";
export declare const OPEN_QUESTION_QUERY = "openQuestion";
export declare const READ_FROM_QUERY = "readFrom";
export declare const EVENTS_QUERY = "events";
export declare const STREAM_ITEMS_QUERY = "streamItems";
export declare const CLAUDE_TRANSCRIPT_SIGNAL = "claudeTranscript";
export declare const CLAUDE_TOOL_UPDATE = "claudeTool";
export declare const CLAUDE_SESSION_QUERY = "claudeSession";
export declare const CLAUDE_CALL_QUERY = "claudeCall";
export declare const EVENTS_TOPIC = "events";
export declare const MODEL_TOPIC = "model";
/** The `type` of the part that a retried model call publishes on `MODEL_TOPIC` before it streams again. */
export declare const MODEL_RESTART = "restart";
export declare const CACHE_TOPIC = "cache";
export declare const DEFAULT_TASK_QUEUE = "teve";
export type WorkflowToolKind = "sleep" | "no_reply" | "ask_question" | "agent" | "task-wait" | "task-cancel" | "program";
/** A message with the ID that its sender chose. The session answers each ID once. */
export interface MessageInput {
    capabilities?: {
        readonly requestInput?: boolean;
    };
    initiatorAuth?: SessionAuthContext;
    clientTools?: readonly import("./client-tool-schema.js").ClientToolDeclaration[];
    /** Set by the trusted HTTP adapter when the channel enables declarations. */
    clientToolsAllowedByChannel?: true;
    /** Set by the trusted HTTP adapter or an opted-in direct client. */
    interactionTransport?: "http" | "direct";
    /** Return when the message is admitted rather than waiting for turn output. */
    admissionOnly?: true;
    id: string;
    text: string;
    channel?: ChannelInput;
    context?: readonly string[];
    ephemeralContext?: readonly string[];
    /**
     * "steer" joins the current turn. "queue" starts a later turn. "idle" waits for all other messages and
     * work.
     */
    turnPolicy?: TurnPolicy;
    files?: readonly FileRef[];
    /**
     * Who sent the message, for a message that comes through no channel. A
     * connection whose `auth` is user-scoped gets a token for this person. A
     * channel names the sender in its own `auth`, and this field then has no effect.
     */
    auth?: SessionAuthContext | null;
    /**
     * Set for a message that the `run` of a dynamic schedule sent. No person is
     * present in the session of such a message, so a question gets no answer
     * and a connection gets no sign-in.
     */
    schedule?: SessionSchedule;
    /**
     * Earlier conversation that the session does not have. Each entry becomes a
     * turn of its own, before the message and its context. A message with
     * `history` does not join a turn that runs. It starts the next one.
     */
    history?: readonly SessionHistoryMessage[];
    metadata?: import("./vendor/eve/shared/json.js").JsonObject;
    matchSteeringCaller?: true;
    /** Requests a separate turn with a schema-validated result in data. */
    outputSchema?: Record<string, unknown>;
    /**
     * The session that gets the answer of this message's turn, as a message.
     * A turn that ends with no answer sends nothing. A message with `replyTo`
     * does not join a turn that runs. It starts the next one.
     */
    replyTo?: ReplyTo;
}
/**
 * Where the answer of a message's turn goes when the turn ends: another
 * session, which gets it as a message with the `idle` policy. The session
 * starts when it does not run. The fields after `session` are for that message.
 */
export interface ReplyTo {
    agent: string;
    session: string;
    context?: readonly string[];
    auth?: SessionAuthContext | null;
    /** Set to tell that session that no person is present in the turn, as for a message of a schedule. */
    schedule?: SessionSchedule;
    /** Formats the forwarded reply or error. The first {text} placeholder receives the original result. */
    text?: {
        reply?: string;
        error?: string;
    };
}
export declare const REPLY_TEXT_PLACEHOLDER = "{text}";
export declare const workflowIdOfSession: (agent: string, session: string) => string;
export declare const sessionNameOfWorkflowId: (workflowId: string, agent: string) => string;
export declare const TASK_WORKFLOW_PREFIX = "teve:task:";
export declare const taskWorkflowId: (parentRunId: string, childId: string) => string;
export declare const isDelegatedWorkflowId: (workflowId: string | undefined) => boolean;
export declare const replyMessageId: (id: string) => string;
export type ReplyInput = Pick<MessageInput, "id" | "text" | "auth">;
export type { SessionHistoryMessage, SessionSchedule };
/**
 * How a message meets a turn that runs. `steer` joins the turn. `queue` waits
 * for the turn to end, ends a `sleep`, and withdraws a question. `idle` waits
 * until the session has no turn and no other message, and ends no wait.
 */
export type TurnPolicy = "steer" | "queue" | "idle";
/**
 * A file by reference. The session keeps the reference, never the bytes: a
 * Temporal workflow cannot record a file of real size. The worker reads the
 * bytes each time it calls the model.
 */
export interface FileRef {
    /** An `https:` URL that the model's provider can read, or a reference from a channel. */
    url: string;
    mediaType: string;
    filename?: string;
}
export interface AnswerInput {
    callId: string;
    answer: string;
    ephemeralContext?: readonly string[];
    channel?: ChannelInput;
    /** Who sent the answer, when it does not carry a `channel` block. */
    auth?: SessionAuthContext | null;
    /** Return once the session admits the answer instead of waiting for the turn to stop. */
    admissionOnly?: true;
    id?: string;
}
export declare const turnIdOf: (number: number) => string;
export interface CancelInput {
    auth?: SessionAuthContext | null;
    /**
     * Pin cancellation to the observed turn. Null targets an idle session. Omitting the ID targets whichever
     * turn is active.
     */
    turnId?: string | null;
}
export interface EmitDataInput {
    data: DataEmittedData;
    firstExecutionRunId: string;
    auth?: SessionAuthContext | null;
}
export interface CompactInput {
    auth?: SessionAuthContext | null;
    admissionOnly?: true;
}
export interface ClearInput {
    auth?: SessionAuthContext | null;
    admissionOnly?: true;
}
/** `accepted` when the session stops the turn that runs. `no_active_turn` when the cancel does nothing. */
export interface CancelResult {
    status: "accepted" | "no_active_turn";
}
export interface WithdrawInput {
    deliveryId: string;
    auth?: SessionAuthContext | null;
}
export interface WithdrawResult {
    status: "withdrawn" | "not_queued";
}
export interface ReadFrom {
    start: number;
    turns: number;
    end: number;
}
export interface EventsPage {
    events: [offset: number, event: PublishedEvent][];
    next: number;
    end: number;
}
/** A question that the session waits on. */
export interface AskedQuestion {
    callId: string;
    interactionId?: string;
    tool: string;
    question: ToolQuestion;
}
/**
 * A sign-in that the session waits on. A tool call needs a connection that the
 * person has not authorized, and the call continues when the provider sends
 * the person back to `callbackUrl`.
 */
export interface AskedSignIn {
    turnId?: string;
    callId: string;
    tool: string;
    attemptId: string;
    name: string;
    displayName?: string;
    url?: string;
    userCode?: string;
    /** When the sign-in can no longer be finished, as an ISO time. */
    expiresAt?: string;
    instructions?: string;
    callbackUrl: string;
    grant?: string;
    principal?: {
        type: string;
        id?: string;
        issuer?: string;
    };
    /** The sender that the sign-in is for. A channel shows the sign-in to this person only. */
    principalId?: string;
}
export type SignInEnding = "accepted" | "declined" | "failed" | "withdrawn" | "expired";
export interface SignInCallbackInput {
    attemptId: string;
    nonce: string;
    name?: string;
    callback: {
        method: string;
        params: Record<string, string>;
        body?: string;
    };
}
/** Where a turn stood when it stopped to wait for a person. An update returns one. */
export type TurnOutcome = {
    type: "admitted";
} | ({
    type: "awaiting-input";
} & TurnPausedData)
/** `data` is the answer of a turn whose message had an `outputSchema`. `text` is then empty. */
 | {
    type: "reply";
    text: string;
    data?: unknown;
} | {
    type: "error";
    message: string;
    code?: string;
    error?: SessionUsageError;
} | {
    type: "cancelled";
    withdrawn?: true;
} | ({
    type: "question";
} & AskedQuestion) | ({
    type: "sign-in";
} & AskedSignIn);
/**
 * The loop that runs an agent's turns. `claude-code` is Claude Code, through
 * the Claude Agent SDK. Without a harness, teve's own loop on the AI SDK runs
 * the turns. The word is Vercel's.
 */
export type Harness = "claude-code";
/** Selects schema fulfillment through the default reply tool or the provider’s native structured output. */
export type StructuredOutput = "reply-tool" | "provider";
export declare const STRUCTURED_OUTPUTS: readonly StructuredOutput[];
export type ClaudePromptPart = {
    type: "text";
    text: string;
} | {
    type: "file";
    url: string;
    mediaType: string;
    filename?: string;
};
export interface ClaudeTranscriptLine {
    type: string;
    uuid?: string;
    [key: string]: unknown;
}
export interface ClaudeTranscriptBatch {
    lines: ClaudeTranscriptLine[];
    bytes: number;
}
export interface ClaudeTranscriptInput extends ClaudeTranscriptBatch {
    turn: string;
    /**
     * The attempt of the turn's activity that sent the lines. Temporal can start
     * a new attempt while an old one still runs, and the session then takes
     * nothing more from the old one.
     */
    attempt: number;
}
export interface ClaudeToolInput {
    turn: string;
    attempt: number;
    /** The ID of the model's `tool_use` block. The session runs each ID once. */
    callId: string;
    tool: string;
    input: unknown;
}
export interface ClaudeSteer {
    uuid: string;
    prompt: ClaudePromptPart[];
}
export interface ClaudeToolOutcome {
    text: string;
    content?: Extract<ToolModelResult, {
        type: "content";
    }>["value"];
    error?: boolean;
    endsTurn?: boolean;
    cancelled?: boolean;
    steer?: ClaudeSteer[];
}
export interface ClaudeCallState {
    known: boolean;
    outcome?: ClaudeToolOutcome;
}
export interface ClaudeSessionPage {
    batches: ClaudeTranscriptBatch[];
    next: number;
    end: number;
}
export declare const MAX_TOOL_RESULT_CHARS = 45000;
/** Without external storage, reserve room for other session state in the 2 MiB Continue-As-New payload. */
export declare const CLAUDE_TRANSCRIPT_LIMIT_BYTES: number;
export declare const CLAUDE_TRANSCRIPT_STORED_LIMIT_BYTES: number;
export type ToolClientOutput = JSONValue;
export type ToolModelResult = {
    type: "text" | "error-text";
    value: string;
} | {
    type: "json";
    value: JSONValue;
} | {
    type: "content";
    value: ({
        type: "text";
        text: string;
    } | ToolMediaPart)[];
};
export interface ToolResultViews {
    clientOutput: ToolClientOutput;
    modelOutput: ToolModelResult;
    attachments?: ToolArtifact[];
    fullResult?: ToolArtifact;
    artifactStorage?: true;
}
/** The accepted sender and channel state at a boundary of a turn. */
export interface TurnIdentity {
    initiator: SessionAuthContext | null;
    current: SessionAuthContext | null;
    channel?: {
        name: string;
        state?: unknown;
    };
}
export declare const DYNAMIC_FRAME_QUERY = "teve.dynamic.frame.v1";
export interface DynamicFrame {
    sessionState?: StateSnapshot;
    turn: TurnRef;
    identity: TurnIdentity;
    input: MessagePart<string>[];
    messages: ModelMessage[];
    stepNumber: number;
}
export interface DynamicMemoBank {
    revision: string;
    entries: Record<string, JSONValue>;
}
export interface DynamicDefinitionsManifest {
    version: 1;
    cadence: "turn" | "step";
    revision: string;
    historyBytes?: number;
    perStep?: boolean;
    prepare?: boolean;
    stop?: boolean;
    channel?: DynamicChannel;
    memos?: DynamicMemoBank;
}
export type DynamicStepSettings = Pick<AgentManifest, "model" | "modelCredential" | "instructions" | "systemBlocks" | "userInstructions" | "sandbox" | "reasoning" | "maxOutputTokens" | "inlineToolAuth" | "compaction" | "modelProfile" | "experimentalCacheAwareWaits" | "providerOptions" | "summaryProviderOptions" | "approvalTimeoutMs">;
export interface DynamicStepDelta {
    taskTargets?: TaskCatalog["targets"];
    revision?: string;
    settings?: Partial<DynamicStepSettings>;
    clearSettings?: (keyof DynamicStepSettings)[];
    tools?: {
        set?: ToolManifest[];
        remove?: string[];
        order?: string[];
    };
    memos?: {
        set?: Record<string, JSONValue>;
        remove?: string[];
    };
    channel?: DynamicChannel;
    modelTaskTargets?: TaskCatalog["targets"];
}
export interface PreparedModelStep {
    stateChange?: StateChange;
    revision?: string;
    delta?: DynamicStepDelta;
    directive?: StepPreparation;
}
/** Identifies the declaration that authorized a call in one workflow run. */
export interface ToolOfferingReference {
    scope?: "turn";
    snapshotId: string;
    /** When preparation filters a fixed turn definition, its closure still uses the opening frame. */
    definitionSnapshotId?: string;
    revision: string;
    source: string;
    sourceDigest?: string;
    bundleDigest?: string;
    policyDigest?: string;
    toolName: string;
    version: string;
}
export type ToolOutputMode = "views-v1";
/** What the workflow knows about a tool. The `execute` function stays in the worker. */
export type DeferredTarget = Pick<ToolManifest, "name" | "timeout" | "retries" | "approval" | "authoredWorkflow" | "outputMode" | "readOnly" | "endsTurn" | "activityLabel"> & {
    source: string;
};
export interface ToolManifest {
    activityLabel?: "dynamic" | "hidden";
    deferredTargets?: DeferredTarget[];
    deferredScheduleTargets?: {
        name: string;
        ambiguous?: true;
    }[];
    protectedConnections?: string[];
    subscription?: true;
    clientOutputSchema?: Record<string, unknown>;
    clientToolFromMessage?: true;
    approval?: true;
    name: string;
    description: string;
    inputSchema: Record<string, unknown>;
    timeout: Duration;
    retries: number;
    outputMode?: ToolOutputMode;
    offering?: ToolOfferingReference;
    providerTool?: WebSearchSelection;
    workflow?: WorkflowToolKind;
    authoredWorkflow?: true;
    builtinBash?: true;
    program?: ProgramOptions;
    taskRead?: true;
    /** Hints that the tool is read-only and safe for Claude Code to run concurrently with other read-only calls. */
    readOnly?: true;
    endsTurn?: true | "conditional";
    connection?: boolean;
}
/**
 * An agent as the workflow sees it. The workflow loads it through an activity
 * at the start of every turn, so an edit to the agent folder applies to the
 * next message without changing workflow code.
 */
export interface AgentManifest {
    sessionStateProtocol?: "update-v1";
    stateChange?: StateChange;
    modelCredential?: {
        name: string;
        revision: string;
    };
    allowClientTools?: true;
    clientToolCatalog?: {
        deferred: string[];
        connectionPrefixes: string[];
        policyRevision?: string;
    };
    approval?: true;
    approvalTimeoutMs?: number | null;
    approvalExemptSignIns?: string[];
    name: string;
    model: string;
    reasoning?: ModelReasoning;
    maxOutputTokens?: number;
    dynamicDefinitions?: DynamicDefinitionsManifest;
    instructions: string;
    systemBlocks?: string[];
    userInstructions?: {
        key: string;
        content: string;
    }[];
    maxSteps: number;
    sessionTimeout: Duration;
    sessionUsage?: SessionUsagePolicy;
    tools: ToolManifest[];
    inlineToolAuth?: true | "v2";
    sandbox?: boolean;
    compaction?: CompactionSettings;
    /** How many bytes of the events of earlier turns the next run keeps. Missing means none. */
    eventHistoryBytes?: number;
    harness?: Harness;
    /**
     * The size of Claude Code's transcript at which the session summarizes the
     * conversation, for an agent on the Claude Code harness. The worker sets it
     * when it has External Storage. Missing means `CLAUDE_TRANSCRIPT_LIMIT_BYTES`.
     */
    claudeTranscriptLimitBytes?: number;
    memory?: MemorySlotManifest[];
    /** Authored hooks under `agent/hooks/`. Omitted when the agent defines no hooks. */
    hooks?: HookManifest;
    /** Older loadAgent results omit this field. Replay must keep the original cache behavior. */
    modelProfile?: ModelCacheProfile;
    experimentalCacheAwareWaits?: boolean;
    /**
     * What `agent.ts` says in `modelOptions.providerOptions`. Every model call
     * of the agent gets them. A session that an earlier version of teve loaded
     * an agent for has none.
     */
    providerOptions?: ModelProviderOptions;
    summaryProviderOptions?: ModelProviderOptions;
    structuredOutput?: "provider";
    cacheKeepWarm?: KeepWarmSettings;
    tasks?: TaskCatalog;
}
export interface TurnRef {
    parent?: ParentSession;
    id: string;
    auth: SessionAuthContext | null;
    channel?: string;
    now: number;
    schedule?: SessionSchedule;
}
export interface ScheduleOccurrenceInput {
    agent: string;
    collection: string;
    namespace: string;
    name: string;
    scheduleId: string;
    expression: ScheduleExpression;
    payload: unknown;
}
export interface FixedScheduleInput {
    agent: string;
    schedule: string;
}
export interface ScheduleOccurrenceRef {
    executionId: string;
    name: string;
    scheduleId: string;
    scheduledAt: string;
    collection: string;
}
export interface ToolSessionRef {
    parent?: ParentSession;
    turnId: string;
    turnSequence: number;
    auth: SessionAuthContext | null;
    initiator: SessionAuthContext | null;
    steeredBy?: SessionAuthContext[];
    steeredByUnidentified?: true;
}
/** The sandbox identity and lifecycle state recorded by the workflow. */
export interface SessionSandboxState extends SandboxSessionState {
    /** The stable ID teve gives the provider for this session, across workflow runs. */
    readonly sessionId: string;
    readonly running?: SandboxRunning;
}
export interface ReadFileStamp {
    readonly byteLength: number;
    readonly contentHash: string;
    readonly filePath: string;
}
export interface SandboxRecord {
    session: SandboxSessionState | null;
    /**
     * The files the model has read, by path. `write_file` and `edit_file` refuse
     * to overwrite a file that the model has not read or that changed since.
     */
    readFiles: Record<string, ReadFileStamp>;
    running?: SandboxRunning;
}
export interface SandboxPatch {
    session?: SandboxSessionState | null;
    readFiles?: Record<string, ReadFileStamp>;
    running?: SandboxRunning | null;
}
export type InteractionEvent = ({
    type: "call.requested";
} & CallRequestedData) | ({
    type: "call.started";
} & CallStartedData) | ({
    type: "call.settled";
} & CallSettledData) | ({
    type: "interaction.opened";
} & import("./interactions.js").TeveInteractionOpenedData) | ({
    type: "interaction.settled";
} & InteractionSettledData) | ({
    type: "response.submitted";
} & ResponseSubmittedData) | ({
    type: "response.admitted";
} & ResponseAdmittedData) | ({
    type: "response.settled";
} & ResponseSettledData) | ({
    type: "turn.paused";
} & TurnPausedData);
export type SessionEvent = InteractionEvent | {
    type: "message.reply";
    id: string;
} | {
    type: "message.user";
    text: string;
    id?: string;
    answers?: string;
    metadata?: MessageInput["metadata"];
} | ({
    type: "question.asked";
} & AskedQuestion) | ({
    type: "signin.asked";
} & AskedSignIn) | {
    type: "signin.settled";
    attemptId: string;
    name: string;
    outcome: SignInEnding;
    reason?: string;
} | {
    type: "tool.call";
    callId: string;
    tool: string;
    input: unknown;
    delegated?: true;
    hidden?: true;
} | {
    type: "tool.result";
    callId: string;
    tool: string;
    output: unknown;
    label?: string;
} | {
    type: "tool.error";
    callId: string;
    tool: string;
    message: string;
} | {
    type: "turn.end";
    text: string;
    data?: unknown;
} | {
    type: "turn.error";
    message: string;
    code?: string;
    error?: SessionUsageError;
} | {
    type: "session.ended";
    outcome: "failed";
    turnId: string;
    error: SessionUsageError;
}
/**
 * A cancel stopped the turn, or a clear did. `id` is the ID of the update
 * that stopped it. `clear` is true when that update was a clear, and the
 * clear's `context.started` follows.
 */
 | {
    type: "turn.cancelled";
    id?: string;
    clear?: true;
} | {
    type: "context.started";
    changeId: string;
    kind: "compaction";
    inputTokens: number;
} | {
    type: "context.started";
    changeId: string;
    kind: "clear";
} | {
    type: "context.settled";
    changeId: string;
    kind: "compaction";
    outcome: "completed" | "failed" | "cancelled";
    stage?: CompactionStage;
    contextTokens?: number;
    message?: string;
} | {
    type: "context.settled";
    changeId: string;
    kind: "clear";
    outcome: "completed";
} | ({
    type: "data.emitted";
    scope?: Scope;
} & DataEmittedData) | TaskEvent;
export interface CancelIgnoredEvent {
    type: "cancel.ignored";
    id: string;
}
export interface MessageWithdrawnEvent {
    type: "message.withdrawn";
    id: string;
}
/**
 * What a session did to keep its prompt cache warm, with the time in
 * milliseconds. Only the stream's `cache` topic has these events.
 */
export type CacheEvent = {
    at: number;
} & ({
    type: "keep-warm.sent";
    read: number;
    written: number;
    uncached: number;
    output: number;
    idleMs: number;
} | {
    type: "keep-warm.failed";
    message: string;
} | {
    type: "keep-warm.ended";
    reason: KeepWarmEnd;
});
export type KeepWarmEnd = "usage-limit" | "idle-limit" | "missed" | "expired" | "failed";
export interface KeepWarmState {
    agent: AgentManifest & {
        cacheKeepWarm: KeepWarmSettings;
    };
    turn: TurnRef;
    outputSchema?: Record<string, unknown>;
    touched: number;
    since: number;
    ended?: KeepWarmEnd;
}
export interface CompactDeliveryEvent {
    type: "compact.delivery";
    id: string;
    outcome?: "applied" | "failed";
    reason?: "session-usage-limit";
}
export type PublishedEvent = (SessionEvent | CancelIgnoredEvent | MessageWithdrawnEvent | CompactDeliveryEvent) & {
    at?: number;
    channelProjected?: true;
};
export interface SessionInput {
    agent: string;
    child?: ChildBinding;
    /** Set only when a session continues as a new workflow run. */
    carried?: CarriedState;
}
export interface CarriedPreparedCompaction {
    messages: ModelMessage[];
    stage: CompactionStage;
    profile: string;
    covers: number;
}
export interface CarriedState {
    sessionState?: StateSnapshot;
    messages: ModelMessage[];
    inbox: string[];
    stream: WorkflowStreamState;
    sandbox?: SandboxRecord;
    channel?: ChannelRecord;
    /** The outcomes of the last updates, by ID. A run answers an update that Temporal delivers again with the same outcome. */
    settled?: [id: string, outcome: TurnOutcome][];
    withdrawals?: [id: string, receipt: {
        owner: string;
        expiresAt: number;
    }][];
    turnEnds?: number[];
    emittedData?: {
        count: number;
        bytes: number;
    };
    history?: [offset: number, event: PublishedEvent][];
    compaction?: CompactionState;
    budget?: {
        total: TokenUsage;
        approvedAt?: TokenUsage;
        windowIndex: number;
        reportedChildUsage?: TokenUsage;
    };
    preparedCompaction?: CarriedPreparedCompaction;
    dynamicCompactionProfile?: string;
    initiator?: SessionAuthContext | null;
    dynamicMemos?: DynamicMemoBank;
    announcedInstructions?: Record<string, string>;
    interactions?: InteractionCarry;
    tasks?: TaskCarry;
    subscriptions?: CarriedSessionSubscriptions;
    childSequence?: number;
    /**
     * The harness of the session's first turn, or null for teve's own loop. A
     * session keeps it for all its turns. A run that an earlier version
     * continued has none, and it then runs on teve's own loop.
     */
    harness?: Harness | null;
    claudeRepliesFrom?: number;
    claude?: {
        id: string;
        batches: ClaudeTranscriptBatch[];
        summary?: string;
        contextTokens?: number;
    };
    keepWarm?: KeepWarmState;
    hasToolArtifacts?: true;
    hooks?: HookCursor;
}
