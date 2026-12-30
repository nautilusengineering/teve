import type { DefinedModel } from "./model-credentials.js";
import type { Approval, ApprovalPolicy } from "./approval/definition.js";
import type { ParentSession } from "./execution/tasks/types.js";
import type { TokenResult, ToolAuthOptions, ToolAuthProvider } from "./tools/auth.js";
import type { Duration } from "@temporalio/common";
import type { FlexibleSchema, JSONValue, ModelMessage } from "ai";
import type { ChannelTo, SessionAuthContext } from "./channels/shims/channel.js";
import type { ModelProvider } from "./model-activity.js";
import type { ToolArtifactStorage } from "./tool-artifacts.js";
import type { CompactionStrategy } from "./compaction.js";
import type { AgentModelOptionsDefinition } from "./prompt-cache.js";
import type { Harness, StructuredOutput } from "./types.js";
import type { HeadersValue } from "./vendor/eve/client/types.js";
import type { MessagePart } from "./vendor/eve/shared/message-content.js";
import type { RuntimeSandboxSession } from "./vendor/eve/shared/sandbox-session.js";
import type { ToolModelOutput, ToolModelOutputContext } from "./vendor/eve/tools/model-output.js";
import type { SessionUsageLimitSetting } from "./session-budget.js";
export interface AgentConfig {
    limits?: {
        readonly sessionUsage?: SessionUsageLimitSetting | false;
    };
    /** Lets identified callers declare client tools for one message. */
    allowClientTools?: boolean;
    /** Applies an approval policy across the native agent’s tools. */
    approval?: ApprovalPolicy<unknown>;
    approvalTimeout?: Duration | null;
    /** Required on a declared subagent. */
    description?: string;
    tool?: false | "deferred";
    /**
     * Resolved by the configured provider, or AI Gateway by default. A dynamic model is selected at the
     * configured cadence.
     */
    model: string | DefinedModel | Dynamic<string | DefinedModel | DynamicModelSelection, ModelContext>;
    /** Enables durable dynamic definitions at turn opening or before each model step. */
    dynamicDefinitions?: "turn" | "step";
    prepareStep?: (ctx: StepPreparationContext) => StepPreparation | void | Promise<StepPreparation | void>;
    stopWhen?: (ctx: StepStopContext) => boolean | Promise<boolean>;
    /** Most model calls one turn may make. Default 20. */
    maxSteps?: number;
    /** Enables eve's optional tools. Omit to keep teve's existing sandbox defaults. */
    defaultTools?: boolean;
    /** Idle session timeout. Defaults to 30 days. */
    sessionTimeout?: Duration;
    /** Summarizes older messages near the model's context limit. Set false to keep the full history. */
    compaction?: false | CompactionConfig;
    /**
     * Byte budget for prior-turn events carried through Continue-As-New. Defaults to zero. Without External
     * Storage the entire carry must fit in a 2 MiB Temporal payload.
     */
    eventHistoryBytes?: number;
    /**
     * Provider options apply to native model calls. Anthropic prompt-cache settings control breakpoint TTL
     * and optional idle warming.
     */
    modelOptions?: AgentModelOptionsDefinition;
    /**
     * "reply-tool" is the default. "provider" requests native structured output and uses the final model
     * response.
     */
    structuredOutput?: StructuredOutput;
    /**
     * Selects the turn loop. The default uses the AI SDK. "claude-code" requires a model supported by that
     * harness.
     */
    harness?: Harness;
}
export declare const MODEL_REASONING_LEVELS: readonly ["provider-default", "none", "minimal", "low", "medium", "high", "xhigh"];
export type ModelReasoning = (typeof MODEL_REASONING_LEVELS)[number];
export interface DynamicModelSelection {
    model: string | DefinedModel;
    reasoning?: ModelReasoning;
    modelContextWindowTokens?: number;
    modelOptions?: Pick<AgentModelOptionsDefinition, "providerOptions" | "promptCache" | "experimentalCacheAwareWaits">;
    maxOutputTokens?: number;
}
export type { CompactionStrategy };
export interface CompactionConfig {
    /** The share of the model's context window at which the session compacts, from 0 to 1. Default 0.9. */
    threshold?: number;
    afterTurnThreshold?: number;
    backgroundThreshold?: number;
    /** The model that writes the summary. Default: the model of the turn. */
    model?: string;
    maxOutputTokens?: number;
    reasoning?: ModelReasoning;
    /**
     * Override the context window for an unlisted model. An unknown window defaults to a 100,000-token
     * compaction threshold.
     */
    contextWindow?: number;
    strategy?: CompactionStrategy;
}
/** What a dynamic function knows about the turn that it runs for. */
export interface DynamicContext {
    session: {
        id: string;
        agent: string;
        parent?: ParentSession;
        /** The name that the caller gave the session: the workflow ID without `teve:<agent>:`. */
        name: string;
        auth: {
            current: SessionAuthContext | null;
            initiator?: SessionAuthContext | null;
        };
    };
    channel: DynamicChannel | {
        name: string;
        kind?: undefined;
        metadata?: undefined;
    } | null;
    turn: {
        id: string;
        input?: readonly MessagePart<string>[];
        status?: "running";
    };
    /** Zero-based model step for agents with explicit cadence. */
    stepNumber?: number;
    now: Date;
    model: {
        id: string;
    };
    messages(): Promise<ModelMessage[]>;
    /**
     * Memoized results must be plain JSON. The callback may execute again after eviction or worker
     * replacement, so keep it free of side effects.
     */
    memo<T>(key: unknown, run: (info: {
        abortSignal: AbortSignal;
        idempotencyKey?: string;
    }) => T | Promise<T>): Promise<T>;
}
export interface DynamicChannel {
    name: string | null;
    kind: `channel:${string}` | "http" | "schedule" | "unknown";
    metadata: Record<string, JSONValue>;
}
export interface StepPreparation {
    appendMessages?: readonly {
        role: "user";
        content: string;
    }[];
    activeTools?: readonly string[];
    toolChoice?: "auto" | "none" | "required" | {
        type: "tool";
        toolName: string;
    };
}
export interface ModelStepSummary {
    readonly stepNumber: number;
    readonly text: string;
    readonly finishReason: string;
    readonly usage: Readonly<{
        inputTokens: number | null;
        outputTokens: number | null;
        totalTokens: number | null;
    }>;
    readonly toolCalls: readonly {
        readonly name: string;
        readonly id: string;
    }[];
    readonly toolResults: readonly {
        readonly name: string;
        readonly id: string;
        readonly output: JSONValue;
    }[];
}
export interface StepStopContext {
    readonly steps: readonly ModelStepSummary[];
    readonly abortSignal: AbortSignal;
}
export interface StepPreparationContext extends StepStopContext {
    readonly session: Readonly<Omit<DynamicContext["session"], "auth"> & {
        auth: Readonly<Required<DynamicContext["session"]["auth"]>>;
    }>;
    readonly channel: Readonly<DynamicChannel>;
    readonly turn: Readonly<Required<DynamicContext["turn"]>>;
    readonly stepNumber: number;
    readonly now: Date;
    readonly model: Readonly<Omit<DynamicModelSelection, "model"> & {
        id: string;
    }>;
    readonly tools: readonly string[];
    messages(): Promise<readonly ModelMessage[]>;
}
/** The context of the function that chooses the model. */
export type ModelContext = Omit<DynamicContext, "model">;
declare const DYNAMIC: unique symbol;
/** A definition that a function builds for each turn of each session. `defineDynamic` returns one. */
export interface Dynamic<T, CONTEXT = DynamicContext> {
    readonly [DYNAMIC]: true;
    resolve(ctx: CONTEXT): T | Promise<T>;
}
/**
 * Builds a definition at the configured turn or model-step cadence. A nullable definition can return
 * null to omit itself.
 */
export declare function defineDynamic<T, CONTEXT = DynamicContext>(resolve: (ctx: CONTEXT) => T | Promise<T>): Dynamic<T, CONTEXT>;
export declare const isDynamic: (value: unknown) => value is Dynamic<unknown, never>;
export interface SkillDefinition {
    description: string;
    content: string;
}
export interface InstructionsDefinition {
    content: string;
    role?: "system" | "user";
    cache?: boolean;
}
/** What a tool knows about its session and the turn that called it. It has eve's names. */
export interface ToolSession {
    readonly parent?: ParentSession;
    readonly id: string;
    readonly turn: {
        readonly id: string;
        readonly sequence: number;
    };
    readonly auth: {
        /** The sender of the message that the turn answers, or `null` when the message named none. */
        readonly current: SessionAuthContext | null;
        /** The sender of the session's first message, or `null` when that message named none. */
        readonly initiator: SessionAuthContext | null;
        readonly steeredBy?: readonly SessionAuthContext[];
        readonly steeredByUnidentified?: true;
    };
}
export interface ToolContext {
    /** The authenticated responder, when a person cleared the call. */
    approval?: {
        readonly responder: SessionAuthContext;
    };
    agent: string;
    sessionId: string;
    session: ToolSession;
    /** Stable across retries. Pair with sessionId for an idempotency key. */
    callId: string;
    toolName: string;
    /** Aborts when Temporal cancels the tool's activity. */
    abortSignal: AbortSignal;
    /** Creates the session sandbox on first access and rejects when the agent has no sandbox. */
    getSandbox(): Promise<RuntimeSandboxSession>;
    getToken(provider: ToolAuthProvider, options?: ToolAuthOptions): Promise<TokenResult>;
    requireAuth(provider: ToolAuthProvider, options?: ToolAuthOptions): never;
    messages(): Promise<readonly ModelMessage[]>;
    readonly channel: DynamicChannel;
    readonly to: ChannelTo;
}
export interface ToolQuestionOption {
    readonly id: string;
    readonly label: string;
    readonly description?: string;
    readonly style?: "primary" | "danger" | "default";
}
export interface ToolQuestion {
    readonly prompt: string;
    readonly title?: string;
    readonly display?: "confirmation" | "select" | "text";
    readonly allowFreeform?: boolean;
    readonly options?: readonly ToolQuestionOption[];
    readonly initialOptionId?: string;
}
export interface ToolAskOptions {
    readonly signal?: AbortSignal;
}
export type ToolAnswer = {
    readonly status: "answered";
    readonly optionId?: string;
    readonly text?: string;
} | {
    readonly status: "cancelled";
} | {
    readonly status: "unavailable";
};
export interface WorkflowToolContext extends ToolContext {
    ask(question: ToolQuestion, options?: ToolAskOptions): Promise<ToolAnswer>;
    step<T>(name: string, fn: () => T | Promise<T>): Promise<T>;
    sleep(duration: Duration): Promise<{
        waitedSeconds?: number;
        interrupted?: boolean;
    }>;
}
declare const AUTHORED_WORKFLOW_TOOL: unique symbol;
export interface WorkflowToolDefinition<INPUT = any, OUTPUT = unknown> extends Omit<ToolDefinition<INPUT, OUTPUT>, "execute"> {
    readonly [AUTHORED_WORKFLOW_TOOL]: true;
    execute(input: INPUT, ctx: WorkflowToolContext): OUTPUT | Promise<OUTPUT>;
}
export type ToolResultOf<OUTPUT> = Awaited<OUTPUT> extends AsyncGenerator<infer YIELD, infer RETURN> ? ([RETURN] extends [void] ? YIELD : RETURN) : Awaited<OUTPUT>;
export interface ToolLabelDefinition<INPUT = unknown, OUTPUT = unknown, PARTIAL = OUTPUT> {
    start(input: Readonly<INPUT>): string;
    delta?(input: Readonly<INPUT>, partial: Readonly<PARTIAL>): string;
    complete?(input: Readonly<INPUT>, output: Readonly<OUTPUT>): string;
}
type ToolProgressOf<OUTPUT> = Awaited<OUTPUT> extends AsyncGenerator<infer YIELD> ? YIELD : ToolResultOf<OUTPUT>;
export interface ToolDefinition<INPUT = any, OUTPUT = unknown> {
    label?: false | ToolLabelDefinition<INPUT, ToolResultOf<OUTPUT>, ToolProgressOf<OUTPUT>>;
    approval?: Approval<INPUT>;
    /** Set false to keep the tool in the root session. */
    availableInSubagents?: boolean;
    deferred?: boolean;
    description: string;
    inputSchema: FlexibleSchema<INPUT> | Record<string, unknown>;
    /** Validates the raw result when a code-mode program calls this tool. */
    outputSchema?: FlexibleSchema<OUTPUT> | Record<string, unknown>;
    /**
     * Runs in the worker as a Temporal activity. Return a JSON-serializable value. An `async *execute` publishes each
     * value it yields as a `call.progress` event.
     */
    execute(input: INPUT, ctx: ToolContext): OUTPUT | Promise<OUTPUT>;
    /** Projects the completed result for the model. The client receives the original result. */
    toModelOutput?(output: ToolResultOf<OUTPUT>, ctx: ToolModelOutputContext): ToolModelOutput | Promise<ToolModelOutput>;
    /**
     * Claude Code may execute read-only calls concurrently. Set this only for side-effect-free,
     * non-interactive tools.
     */
    readOnly?: boolean;
    endsTurn?: boolean | {
        decide(output: ToolResultOf<OUTPUT>): boolean | Promise<boolean>;
    }["decide"];
    /** Longest one attempt may run. Default 5 minutes. */
    timeout?: Duration;
    /**
     * Automatic retries after a tool failure. Defaults to zero. Make side effects idempotent before enabling
     * retries.
     */
    retries?: number;
}
/** A tool fulfilled by an identified client after any applicable approval. */
export interface ClientToolDefinition<INPUT = any> extends Pick<ToolDefinition<INPUT>, "approval" | "description" | "inputSchema"> {
    execute?: never;
    label?: never;
    deferred?: never;
    endsTurn?: never;
    outputSchema: FlexibleSchema<unknown> | Record<string, unknown>;
    toModelOutput?: never;
    timeout?: never;
    retries?: never;
}
export interface TeveConfig {
    /** AI SDK provider that resolves every agent's `model`. Default: the AI Gateway. */
    provider?: ModelProvider;
    /** Temporal task queue for the worker and its sessions. Default `"teve"`. */
    taskQueue?: string;
    /**
     * Temporal Cloud namespace for teve start. TEMPORAL_ADDRESS overrides its endpoint. Local development
     * uses the local server.
     */
    temporal?: string;
    toolArtifacts?: ToolArtifactStorage;
}
export type RemoteAgentUrl = string | (() => string | Promise<string>);
export type OutboundAuthFn = () => Promise<{
    readonly headers: Readonly<Record<string, string>>;
}>;
export interface RemoteAgentDefinition {
    readonly auth?: OutboundAuthFn;
    readonly description: string;
    readonly forwardPrincipal?: boolean;
    readonly headers?: HeadersValue;
    readonly kind: "remote";
    readonly path: string;
    readonly tool?: boolean | "deferred";
    readonly url: RemoteAgentUrl;
}
export type RemoteAgentDefinitionInput = Omit<RemoteAgentDefinition, "kind" | "path"> & {
    readonly path?: string;
};
export declare function defineRemoteAgent(input: RemoteAgentDefinitionInput): RemoteAgentDefinition;
export interface QueueAgentDefinition {
    description: string;
    agent: string;
    taskQueue: string;
    authorize(auth: SessionAuthContext): boolean;
    tool?: false;
}
export declare function defineQueueAgent(config: QueueAgentDefinition): {
    description: string;
    agent: string;
    taskQueue: string;
    authorize(auth: SessionAuthContext): boolean;
    tool?: false;
    kind: "remote";
};
export declare const defineAgent: (config: AgentConfig) => AgentConfig;
declare const DISABLED_TOOL: unique symbol;
/** What `disableTool` returns. */
export interface DisabledTool {
    readonly [DISABLED_TOOL]: true;
}
/** Removes the optional tool or schedule-tool set named by the file that exports this marker. */
export declare const disableTool: () => DisabledTool;
export declare const isDisabledTool: (value: unknown) => value is DisabledTool;
export declare function defineTool<INPUT, OUTPUT = unknown>(tool: ToolDefinition<INPUT, OUTPUT>): ToolDefinition<INPUT, OUTPUT>;
export declare function defineTool<INPUT>(tool: ClientToolDefinition<INPUT>): ClientToolDefinition<INPUT>;
export declare function defineWorkflowTool<INPUT = any, OUTPUT = unknown>(tool: Omit<WorkflowToolDefinition<INPUT, OUTPUT>, typeof AUTHORED_WORKFLOW_TOOL>): WorkflowToolDefinition<INPUT, OUTPUT>;
export declare const isAuthoredWorkflowTool: (value: unknown) => value is WorkflowToolDefinition;
/** A skill as a module: `skills/<name>.ts` default-exports one, or a `defineDynamic` that returns one. */
export declare const defineSkill: (skill: SkillDefinition) => SkillDefinition;
/** Instructions as a module: `instructions.ts` or a file in `instructions/` default-exports them. */
export declare const defineInstructions: (instructions: InstructionsDefinition) => InstructionsDefinition;
export declare const defineConfig: (config: TeveConfig) => TeveConfig;
