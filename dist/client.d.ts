import { type ActiveTurnSnapshot } from "./active-turn.js";
import type { ChildOpened } from "./execution/tasks/types.js";
import { type TaskReadCursor } from "./subagents/read.js";
import { type Client } from "@temporalio/client";
import type { LanguageModelStreamPart, ModelMessage } from "ai";
import { type SessionAuthContext } from "./channels/shims/channel.js";
import { type PendingInteraction, type RespondInput, type RespondReceipt, type ClientToolReceipt, type ClientToolResult } from "./interactions.js";
import { type ClientToolDeclaration } from "./client-tool-schema.js";
import { createToolClaim } from "./shared.js";
import type { Answer } from "./vendor/eve/protocol/session-events/families/response.js";
import { type AnswerInput, type EmitDataInput, type CompactInput, type CancelInput, type CancelResult, type WithdrawInput, type WithdrawResult, type FileRef, type MessageInput, type PublishedEvent, type SessionEvent, type SessionSandboxState, type TurnPolicy } from "./types.js";
export type { AnswerInput, AskedQuestion, AskedSignIn, CacheEvent, CancelInput, CancelResult, WithdrawInput, WithdrawResult, FileRef, MessageInput, ReplyTo, SessionEvent, SessionSandboxState, TurnOutcome, TurnPolicy, } from "./types.js";
export type { ActiveTurnSnapshot, ActiveTurnTaskSummary, ActiveTurnWaitKind } from "./active-turn.js";
export type { PendingInteraction, RespondInput, RespondReceipt, Answer, ClientToolReceipt, ClientToolResult };
export { type ChannelFile, channelFileUrl } from "./file-ref.js";
export type ModelSource = Extract<LanguageModelStreamPart, {
    type: "source";
}>;
type TextDelta = {
    type: "text.delta";
    text: string;
};
/** The model's reasoning as it streams, when the reader asks for it with `includeReasoning`. */
type ReasoningDelta = {
    type: "reasoning.delta";
    text: string;
};
/** A model call started over. Drop text and reasoning since the last `tool.result` or `tool.error`, or since the turn began. */
type TextReset = {
    type: "text.reset";
};
type ModelOutput = TextDelta | ReasoningDelta | TextReset | ModelSource;
/** A session event or streamed text. Includes provider sources and reasoning when requested. */
export type SessionOutput<IncludeSources extends boolean = false> = SessionEvent | TextDelta | ReasoningDelta | TextReset | (true extends IncludeSources ? ModelSource : never);
interface SourceOptions<IncludeSources extends boolean> {
    includeSources?: IncludeSources;
    /**
     * Also yield the model's reasoning as `reasoning.delta`, for providers that stream it. Claude Opus 4.7 and later,
     * Sonnet 5 and later, Haiku 5.5 and Fable stream empty thinking text unless the agent sets
     * `modelOptions.providerOptions.anthropic.thinking` to `{ type: "adaptive", display: "summarized" }`.
     */
    includeReasoning?: boolean;
    signal?: AbortSignal;
}
export interface SessionRef {
    agent: string;
    session: string;
}
export type { ClientToolDeclaration };
export interface SendMessageOptions<IncludeSources extends boolean = false> extends SessionRef, SourceOptions<IncludeSources> {
    clientTools?: readonly ClientToolDeclaration[];
    text: string;
    taskQueue?: string;
    /** Advertise this backend's ability to answer approvals and complete client tools. */
    approvals?: boolean;
    context?: readonly string[];
    ephemeralContext?: readonly string[];
    /**
     * What happens when a turn runs. `steer`, the default, adds the message to
     * that turn before its next model call. `queue` keeps it for the next turn.
     * `idle` keeps it until the session has no turn and no other message.
     */
    turnPolicy?: TurnPolicy;
    /**
     * Files for the model. A file's `url` is an `https:` URL that the model's
     * provider can read, or a `channelFileUrl` that one of the agent's channels
     * reads with its `fetchFile`.
     */
    files?: readonly FileRef[];
    /** Who sent the message. A user-scoped connection gets a token for this person. */
    auth?: MessageInput["auth"];
    /**
     * Earlier conversation that the session does not have, such as a chat that an app kept after its
     * session ended. Each `{ role, text }` entry becomes a turn of its own, before the message. A
     * message with `history` does not join a turn that runs. It starts the next one. The message and its
     * history travel in one Temporal Update, whose input the server limits (2 MB by default).
     */
    history?: MessageInput["history"];
    /**
     * The message's ID, and the ID of its Update. A repeat in the same workflow run, or after continue-as-new for the
     * session's last 32 messages, starts no second turn: `sendMessage` yields the first send's outcome as its one
     * event, such as `turn.end`. A repeat of a message that `submitMessage` admitted yields that message's turn, as
     * `streamTurn` does. Default: a new random ID.
     */
    deliveryId?: string;
    /**
     * A JSON Schema for the answer. The turn's `turn.end` value then has the
     * answer as `data`, and an empty `text`. A turn that ends with no such
     * answer fails. A message with `outputSchema` does not join a turn that
     * runs. It starts the next one.
     */
    outputSchema?: MessageInput["outputSchema"];
    /**
     * The session that gets the answer of this message's turn, as a message
     * with the `idle` policy. A turn that ends with no answer sends nothing.
     */
    replyTo?: MessageInput["replyTo"];
}
export interface AnswerQuestionOptions<IncludeSources extends boolean = false> extends SessionRef, SourceOptions<IncludeSources> {
    callId: string;
    answer: string;
    /** Who sent the answer. Required when answering a question opened by a subscription event turn. */
    auth?: AnswerInput["auth"];
}
export declare const sessionWorkflowId: (ref: SessionRef) => string;
/** Starts or resumes the session and streams output until the turn finishes or pauses for a question. */
export declare function sendMessage<IncludeSources extends boolean = false>(client: Client, options: SendMessageOptions<IncludeSources>): AsyncGenerator<SessionOutput<IncludeSources>>;
export declare function sendMessage(client: Client, options: SendMessageOptions): AsyncGenerator<SessionOutput>;
/** Durably admits a message and releases its Update slot before the turn completes. */
export declare function submitMessage(client: Client, options: SendMessageOptions): Promise<{
    deliveryId: string;
}>;
/** Reads a turn through its next pause or terminal event, starting at a durable stream offset. */
export declare function streamTurn<IncludeSources extends boolean = false>(client: Client, ref: SessionRef, offset: number, deliveryId?: string, options?: SourceOptions<IncludeSources>): AsyncGenerator<SessionOutput<IncludeSources>>;
export declare function streamTurn(client: Client, ref: SessionRef, offset: number, deliveryId?: string): AsyncGenerator<SessionOutput>;
/** Returns the current durable stream offset. Capture it before submitting a response. */
export declare function sessionStreamOffset(client: Client, ref: SessionRef): Promise<number>;
export declare function emitData(client: Client, options: SessionRef & EmitDataInput["data"] & Pick<EmitDataInput, "auth">): Promise<void>;
/** Lists open interactions without using a Temporal Update slot. */
export declare function pendingInteractions(client: Client, ref: SessionRef, auth?: SessionAuthContext | null): Promise<PendingInteraction[]>;
/** Submits a batch using a verified backend identity, then returns after the decisions are recorded. */
export declare function respond(client: Client, options: SessionRef & Omit<RespondInput, "deliveryId"> & {
    deliveryId?: string;
}): Promise<RespondReceipt>;
/** Generate and retain one claim per client instance and interaction. */
export { createToolClaim };
type ToolClaimOptions = SessionRef & {
    interactionId: string;
    claim: string;
    auth: SessionAuthContext;
};
/** Claim a pending tool before executing any work for it. Identical retries keep the same claim. */
export declare function claimTool(client: Client, options: ToolClaimOptions): Promise<ClientToolReceipt>;
/** Submit one output or error under the claim. An invalid output leaves the call pending. */
export declare function submitToolResult(client: Client, options: ToolClaimOptions & ClientToolResult): Promise<ClientToolReceipt>;
/** Answers a pending question and streams the resumed turn. Stale question IDs are rejected. */
export declare function answerQuestion<IncludeSources extends boolean = false>(client: Client, options: AnswerQuestionOptions<IncludeSources>): AsyncGenerator<SessionOutput<IncludeSources>>;
export declare function answerQuestion(client: Client, options: AnswerQuestionOptions): AsyncGenerator<SessionOutput>;
/**
 * Acknowledges cancellation of the targeted turn immediately. Follow the stream for the terminal
 * outcome.
 */
export declare function cancelTurn(client: Client, options: SessionRef & CancelInput): Promise<CancelResult>;
export declare function withdrawMessage(client: Client, options: SessionRef & WithdrawInput): Promise<WithdrawResult>;
/**
 * Cancels any active turn and clears its conversation while preserving the session, channel, and
 * sandbox.
 */
export declare function clearSession(client: Client, ref: SessionRef & Pick<CancelInput, "auth">): Promise<void>;
export declare function getTurnState(client: Client, ref: SessionRef): Promise<ActiveTurnSnapshot>;
export declare function compactSession(client: Client, ref: SessionRef & Pick<CompactInput, "auth">): Promise<void>;
/** The session's conversation so far, as AI SDK messages. */
export declare const getMessages: (client: Client, ref: SessionRef) => Promise<ModelMessage[]>;
/** Reads the recorded sandbox state without opening it. */
export declare const getSandboxState: (client: Client, ref: SessionRef) => Promise<SessionSandboxState | null>;
/** Ends the current session and cleans up its sandbox. Reusing the session ID starts a new conversation. */
export declare function endSession(client: Client, ref: SessionRef): Promise<void>;
export type { ChildOpened } from "./execution/tasks/types.js";
export type { TaskReadCursor, TaskSnapshot } from "./subagents/read.js";
/** Reads recent events without subscribing to the child's stream. */
export declare function readTask(client: Client, options: SessionRef & {
    taskId: string;
    auth?: MessageInput["auth"];
    cursor?: TaskReadCursor;
}): Promise<import("./subagents/read.js").TaskSnapshot>;
/** Follows a child from a recorded child.opened event. Resume at the last offset plus one. */
export declare function followTask(client: Client, options: SessionRef & {
    child: ChildOpened;
    auth?: MessageInput["auth"];
    offset?: number;
}): AsyncGenerator<{
    offset: number;
    event: PublishedEvent | ModelOutput;
}>;
