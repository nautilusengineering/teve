import { type StateChange, type StateSnapshot } from "./session-state.js";
import { type CredentialedModelCall, type CredentialedModelAttempt } from "./credentialed-model-activity.js";
import { type Model } from "./model-activity.js";
import type { CredentialModel } from "./model-credentials.js";
import type { ApprovalResponse, ApprovalResponseDecision, ConnectionToolAnnotations } from "./approval/definition.js";
import { type ApprovalClearance, type ApprovalMemory, type EvaluatedApproval } from "./approval/evaluation.js";
import { type ChildBinding } from "./execution/tasks/types.js";
import { type InlineAuthOutcome, type InlineAuthPhase } from "./tool-auth-ref.js";
import { type ChannelRecord, type SegmentInput, type SegmentResult } from "./channels/deliver.js";
import type { SessionAuthContext } from "./channels/shims/channel.js";
import type { ClaudeCredentials } from "./claude-code/credentials.js";
import { type ClaudeSdk, type ClaudeTurnInput, type ClaudeTurnResult } from "./claude-code/turn.js";
import { type CompletedSignIn, type ConnectionToolResult, type StartedSignIn } from "./connections/runtime.js";
import type { ModelMessage } from "ai";
import { type WorkflowToolState, type WorkflowToolSuspendResult } from "./workflow-tool.js";
import type { TokenUsage } from "./session-budget.js";
import type { ProgramStepInput } from "./execution/code-mode/types.js";
import { type AgentRegistry } from "./loader.js";
import { type HookLinesInput, type HookLinesResult, type HookTurnInput, type HookTurnResult } from "./hooks/types.js";
import { type MemoryCapturePhase } from "./memory.js";
import type { AgentPromptCacheDefinition, ModelCacheProfile } from "./prompt-cache.js";
import type { SandboxSessionEndReason, SandboxSessionState } from "./sandbox/runtime.js";
import { type FixedScheduleRun, type OccurrenceInput } from "./schedules/runtime.js";
import { type ToolArtifactStorage } from "./tool-artifacts.js";
import { retireSessionSubscriptions as retireSubscriptions } from "./subscriptions/client.js";
import { type CommitSubscriptionInput, type DeliverSubscriptionEventInput, type DeliverSubscriptionEventResult, type PrepareSubscriptionInput } from "./subscriptions/types.js";
import { type AgentManifest, type PreparedModelStep, type MessageInput, type SandboxPatch, type SandboxRecord, type ToolOutputMode, type ToolManifest, type ToolOfferingReference, type ToolResultViews, type ToolSessionRef, type TurnRef, type TurnIdentity } from "./types.js";
import type { Answer } from "./vendor/eve/shared/input.js";
export interface RunToolInput {
    conditionalEndsTurn?: true;
    delegatingModel?: string;
    stateReadRunId?: string;
    sessionState?: StateSnapshot;
    stateOperation?: number;
    connectionName?: string;
    connectionOperation?: {
        version: string;
        annotations?: ConnectionToolAnnotations;
    };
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
    programAgent?: {
        target: string;
        input: unknown;
    };
    clientDeclaration?: {
        inputSchema: ToolManifest["inputSchema"];
        policyRevision: string;
    };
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
    compaction?: {
        modelId: string;
        usageInputTokens: number | null;
    };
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
    delivery: {
        message?: string;
        answers?: readonly Answer[];
        state?: unknown;
    };
    auth: SessionAuthContext | null;
}
export type DeliverToChannelInput = SegmentInput & {
    agent: string;
    sessionState?: StateSnapshot;
    stateOperation?: number;
};
export interface SendToSessionInput {
    agent: string;
    workflowId: string;
    message: MessageInput;
}
export type ScheduleOccurrenceActivityInput = OccurrenceInput & {
    agent: string;
};
export declare function createActivities(registry: AgentRegistry, options?: ActivityOptions): {
    resolveChildModel(agent: string, model: string, reasoning: import("./define.js").ModelReasoning | undefined, request: RunToolInput): Promise<import("./define.js").DynamicModelSelection>;
    admitChild(agent: string, admission: import("./execution/tasks/types.js").ChildAdmission, request: RunToolInput): Promise<void>;
    readParentSteering(call: import("./execution/tasks/types.js").ChildCall, after: number): Promise<import("./execution/tasks/types.js").ChildSteering>;
    closeChild(binding: ChildBinding): Promise<void>;
    probeRemoteCreate(agent: string, admission: import("./execution/tasks/types.js").ChildAdmission, request: RunToolInput): Promise<import("./execution/tasks/types.js").RemoteCreateScope | undefined>;
    admitRemoteChild(agent: string, admission: import("./execution/tasks/types.js").ChildAdmission, request: RunToolInput, session?: import("./execution/tasks/types.js").RemoteSession, create?: import("./execution/tasks/types.js").RemoteCreateScope | false): Promise<import("./execution/tasks/types.js").RemoteDelivery>;
    waitRemoteChild(parent: string, agent: string, binding: ChildBinding, delivery: import("./execution/tasks/types.js").RemoteDelivery, next: number): Promise<{
        outcome: import("./execution/tasks/types.js").TaskOutcome;
        next: number;
        usage?: TokenUsage;
    }>;
    closeRemoteChild(parent: string, agent: string, binding: ChildBinding, remote: import("./execution/tasks/types.js").RemoteSession, cancel: boolean): Promise<void>;
    invokeCredentialedModel(input: CredentialedModelCall): Promise<CredentialedModelAttempt>;
    runWorkflowProgramStep(input: ProgramStepInput): Promise<import("./execution/code-mode/types.js").ProgramStepResult>;
    receiveFromChannel({ agent, sessionState, stateOperation, ...args }: ReceiveFromChannelInput): Promise<{
        state: unknown;
        message?: string;
        requestInput?: true;
    } & {
        stateChange?: StateChange;
    }>;
    prepareSubscription(input: PrepareSubscriptionInput): Promise<import("./subscriptions/types.js").PreparedSubscription>;
    commitSubscription({ prepared, ...registration }: CommitSubscriptionInput): Promise<import("./subscriptions/types.js").RegisterSubscriptionResult>;
    stopSubscription({ value, ...caller }: {
        value: unknown;
        sessionId: string;
        firstExecutionRunId: string;
        auth: SessionAuthContext | null;
        deadlineAt: number;
    }): Promise<string>;
    deliverSubscriptionEvent({ route, binding, occurrence, deadlineAt }: DeliverSubscriptionEventInput): Promise<DeliverSubscriptionEventResult>;
    retireSessionSubscriptions(input: Parameters<typeof retireSubscriptions>[1]): Promise<void>;
    /** Heartbeat the last delivered stream position so an Activity retry resumes without posting twice. */
    deliverToChannel({ agent, sessionState, stateOperation, ...args }: DeliverToChannelInput): Promise<SegmentResult & {
        stateChange?: StateChange;
    }>;
    runConnectionTool(args: RunConnectionToolInput): Promise<ConnectionToolResult>;
    startSignIn(args: StartSignInInput): Promise<StartedSignIn>;
    loadAgent(name: string, turn?: TurnRef | "reply", snapshot?: string, historyBytes?: number, options?: true | ChildBinding, state?: StateSnapshot, stateOperation?: number): Promise<AgentManifest>;
    evaluateSessionUsage(name: string, revision: string, usage: {
        total: TokenUsage;
        window: TokenUsage;
    }): Promise<boolean>;
    resolveModelStep(name: string, _revision: string, snapshot: string, previous: string, needsReply?: boolean, state?: StateSnapshot, stateOperation?: number): Promise<PreparedModelStep>;
    stopModelStep(name: string, _revision: string, snapshot: string, state?: StateSnapshot, stateOperation?: number): Promise<boolean | {
        stop: boolean;
        stateChange?: StateChange;
    }>;
    recallMemory({ agent: name, turn, sequence, input }: RecallMemoryInput): Promise<ModelMessage[]>;
    captureMemory({ agent: name, phase, turn, sequence, input, messages, compaction, step }: CaptureMemoryInput): Promise<void>;
    evaluateToolApproval(args: RunToolInput, memory: ApprovalMemory, pending: readonly string[], recheck?: boolean): Promise<EvaluatedApproval>;
    authorizeToolApproval(args: RunToolInput, interactionId: string, expectedInput: string, response: ApprovalResponse): Promise<ApprovalResponseDecision>;
    archiveToolResult(output: unknown, idleMs: number): Promise<import("./tool-media-ref.js").ToolArtifact | undefined>;
    leaseToolArtifacts(idleMs: number, operation: "extend" | "close"): Promise<void>;
    closeDelegatedArtifactLease(workflowId: string, firstRunId: string, expiresAt: number): Promise<void>;
    releaseConversationMedia(handles: string[]): Promise<void>;
    resolveToolStartLabel(args: RunToolInput): Promise<string | undefined>;
    runTool(args: RunToolInput): Promise<unknown>;
    runClaudeCodeTurn(args: ClaudeTurnInput): Promise<ClaudeTurnResult>;
    runSandboxTool({ sandbox, sandboxSession, ...args }: RunSandboxToolInput): Promise<SandboxToolResult>;
    stopIdleSandbox(args: StopIdleSandboxInput): Promise<void>;
    dispatchScheduleOccurrence({ agent, ...input }: ScheduleOccurrenceActivityInput): Promise<{
        sessionIds: string[];
    }>;
    runFixedSchedule({ agent, ...run }: FixedScheduleRun & {
        agent: string;
    }): Promise<{
        sessionIds: string[];
    }>;
    failScheduleOccurrence({ agent, ...input }: ScheduleOccurrenceActivityInput & {
        reason: string;
    }): Promise<void>;
    /**
     * Return after admission. Retrying this Activity must reuse the message ID so the recipient executes it
     * once.
     */
    sendToSession({ agent, workflowId, message }: SendToSessionInput): Promise<void>;
    endSandbox(args: EndSandboxInput): Promise<void>;
    runHookLines(args: HookLinesInput & {
        sessionState?: StateSnapshot;
        stateOperation?: number;
    }): Promise<HookLinesResult & {
        stateChange?: StateChange;
    }>;
    runTurnHooks(args: HookTurnInput & {
        sessionState?: StateSnapshot;
        stateOperation?: number;
    }): Promise<HookTurnResult & {
        stateChange?: StateChange;
    }>;
};
export type TeveActivities = ReturnType<typeof createActivities>;
