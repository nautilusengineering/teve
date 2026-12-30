import { TURN_STATE_QUERY, type ActiveTurnSnapshot } from "./active-turn.js";
import { createHash, randomUUID } from "node:crypto";
import { taskOwner } from "./execution/tasks/table.js";
import type { ChildOpened } from "./execution/tasks/types.js";
import { boundTask, readTaskSnapshot, type TaskReadCursor } from "./subagents/read.js";
import {
  type Client,
  WithStartWorkflowOperation,
  WorkflowNotFoundError,
  WorkflowUpdateFailedError,
  type WorkflowUpdateHandle,
} from "@temporalio/client";
import { ApplicationFailure, type Workflow } from "@temporalio/common";
import { WorkflowStreamClient } from "@temporalio/workflow-streams/client";
import type { LanguageModelStreamPart, ModelMessage } from "ai";
import { SessionNotActiveError, type SessionAuthContext } from "./channels/shims/channel.js";
import { sessionData } from "./session-data.js";
import {
  identified, principalTuple, responseSignature, type PendingInteraction, type RespondInput, type RespondReceipt,
  type ClaimToolInput, type ClientToolReceipt, type ClientToolResult, type SubmitToolResultInput,
} from "./interactions.js";
import { clientJson, clientToolDeclarations, type ClientToolDeclaration } from "./client-tool-schema.js";
import { readSessionStream } from "./session-stream.js";
import { CLIENT_TOOL_CLAIM_HEX, clientToolResultKind, createToolClaim } from "./shared.js";
import type { Answer } from "./vendor/eve/protocol/session-events/families/response.js";
import {
  ANSWER_UPDATE,
  type AnswerInput,
  CANCEL_UPDATE,
  CLEAR_UPDATE,
  EMIT_DATA_UPDATE,
  type EmitDataInput,
  COMPACT_UPDATE,
  type CompactInput,
  CLAIM_TOOL_UPDATE,
  SUBMIT_TOOL_RESULT_UPDATE,
  type CancelInput,
  type CancelResult,
  type WithdrawInput,
  type WithdrawResult,
  WITHDRAW_UPDATE,
  DEFAULT_TASK_QUEUE,
  EVENTS_QUERY,
  EVENTS_TOPIC,
  type EventsPage,
  type FileRef,
  MESSAGE_UPDATE,
  MESSAGES_QUERY,
  MODEL_RESTART,
  PENDING_INTERACTIONS_QUERY,
  RESPOND_UPDATE,
  type MessageInput,
  MODEL_TOPIC,
  type PublishedEvent,
  SANDBOX_STATE_QUERY,
  SESSION_WORKFLOW,
  type SessionEvent,
  type SessionInput,
  type SessionSandboxState,
  type TurnOutcome,
  type TurnPolicy,
  workflowIdOfSession,
} from "./types.js";

export type {
  AnswerInput,
  AskedQuestion,
  AskedSignIn,
  CacheEvent,
  CancelInput,
  CancelResult,
  WithdrawInput,
  WithdrawResult,
  FileRef,
  MessageInput,
  ReplyTo,
  SessionEvent,
  SessionSandboxState,
  TurnOutcome,
  TurnPolicy,
} from "./types.js";

export type { ActiveTurnSnapshot, ActiveTurnTaskSummary, ActiveTurnWaitKind } from "./active-turn.js";
export type { PendingInteraction, RespondInput, RespondReceipt, Answer, ClientToolReceipt, ClientToolResult };

export { type ChannelFile, channelFileUrl } from "./file-ref.js";

export type ModelSource = Extract<LanguageModelStreamPart, { type: "source" }>;

type TextDelta = { type: "text.delta"; text: string };
/** The model's reasoning as it streams, when the reader asks for it with `includeReasoning`. */
type ReasoningDelta = { type: "reasoning.delta"; text: string };
/** A model call started over. Drop text and reasoning since the last `tool.result` or `tool.error`, or since the turn began. */
type TextReset = { type: "text.reset" };
type ModelOutput = TextDelta | ReasoningDelta | TextReset | ModelSource;

/** A session event or streamed text. Includes provider sources and reasoning when requested. */
export type SessionOutput<IncludeSources extends boolean = false> =
  SessionEvent | TextDelta | ReasoningDelta | TextReset | (true extends IncludeSources ? ModelSource : never);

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

function modelOutput(data: unknown, decoder: TextDecoder, reasoning = false): ModelOutput | undefined {
  const part = JSON.parse(decoder.decode(data as Uint8Array)) as
    | ModelSource
    | { type: "text-delta" | "reasoning-delta"; delta?: string }
    | { type: typeof MODEL_RESTART };
  if (part.type === "text-delta" && part.delta) return { type: "text.delta", text: part.delta };
  if (part.type === "reasoning-delta" && part.delta && reasoning) return { type: "reasoning.delta", text: part.delta };
  if (part.type === MODEL_RESTART) return { type: "text.reset" };
  if (part.type === "source") return part;
}

export interface SessionRef {
  agent: string;
  session: string;
}

export type { ClientToolDeclaration };

export interface SendMessageOptions<IncludeSources extends boolean = false>
  extends SessionRef, SourceOptions<IncludeSources> {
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

export interface AnswerQuestionOptions<IncludeSources extends boolean = false>
  extends SessionRef, SourceOptions<IncludeSources> {
  callId: string;
  answer: string;
  /** Who sent the answer. Required when answering a question opened by a subscription event turn. */
  auth?: AnswerInput["auth"];
}

export const sessionWorkflowId = (ref: SessionRef) => workflowIdOfSession(ref.agent, ref.session);

const ignoreNotFound = (error: unknown) => {
  if (error instanceof WorkflowNotFoundError) return undefined;
  throw error;
};

const refusal = (error: unknown) =>
  error instanceof WorkflowUpdateFailedError && error.cause ? new Error(error.cause.message, { cause: error }) : error;

async function beforeAbort<T>(client: Client, signal: AbortSignal | undefined, run: () => Promise<T>): Promise<T> {
  if (signal === undefined) return await run();
  signal.throwIfAborted();
  try {
    return await client.connection.withAbortSignal(signal, run);
  } catch (error) {
    signal.throwIfAborted();
    throw error;
  }
}

async function* readTurn(
  client: Client,
  workflowId: string,
  offset: number,
  begins?: (event: SessionEvent) => boolean,
  options: SourceOptions<boolean> = {},
  signal?: AbortSignal,
  deliveryId?: string,
  runId?: string,
): AsyncGenerator<SessionOutput<boolean>> {
  const decoder = new TextDecoder();
  let begun = begins === undefined;
  for await (const item of readSessionStream(client, workflowId, [EVENTS_TOPIC, MODEL_TOPIC], offset, signal, runId)) {
    if (item.topic === MODEL_TOPIC) {
      if (!begun) continue;
      const output = modelOutput(item.data, decoder, options.includeReasoning);
      if (output !== undefined && (output.type !== "source" || options.includeSources)) yield output;
      continue;
    }
    const published = item.data as PublishedEvent;
    if (published.type === "cancel.ignored" || published.type === "compact.delivery") continue;
    if (published.type === "message.withdrawn") {
      if (begun || published.id !== deliveryId) continue;
      yield { type: "turn.cancelled", id: published.id };
      return;
    }
    const { at: _at, channelProjected: _channelProjected, ...event } = published;
    begun ||= begins?.(event) ?? true;
    if (!begun) continue;
    yield event;
    if (
      event.type === "turn.end" ||
      event.type === "turn.error" ||
      event.type === "turn.cancelled" ||
      event.type === "question.asked" ||
      event.type === "turn.paused"
    ) {
      return;
    }
  }
}

/** The event that a turn's outcome ends a reader with. */
function outcomeEvent(outcome: Exclude<TurnOutcome, { type: "admitted" }>): SessionEvent {
  switch (outcome.type) {
    case "reply": {
      const { type: _type, ...ended } = outcome;
      return { type: "turn.end", ...ended };
    }
    case "error": {
      const { type: _type, ...error } = outcome;
      return { type: "turn.error", ...error };
    }
    case "cancelled":
      return { type: "turn.cancelled" };
    case "question": {
      const { type: _type, ...asked } = outcome;
      return { type: "question.asked", ...asked };
    }
    case "awaiting-input": {
      const { type: _type, ...paused } = outcome;
      return { type: "turn.paused", ...paused };
    }
    case "sign-in": {
      const { type: _type, ...asked } = outcome;
      return { type: "signin.asked", ...asked };
    }
  }
}

/** The offset of the first event at or after `offset` in the session's stream that `mine` matches. */
async function streamOffsetOf(client: Client, workflowId: string, offset: number, deliveryId: string, mine: (event: SessionEvent) => boolean) {
  const handle = client.workflow.getHandle(workflowId);
  for (let from = offset; ;) {
    const page = await handle.query<EventsPage, [number]>(EVENTS_QUERY, from);
    const found = page.events.find(([, event]) =>
      event.type === "message.withdrawn" ? event.id === deliveryId : event.type !== "cancel.ignored" && event.type !== "compact.delivery" && mine(event));
    if (found !== undefined) return found[0];
    if (page.next >= page.end || page.next <= from) return undefined;
    from = page.next;
  }
}

type TurnReader = (signal: AbortSignal) => AsyncGenerator<SessionOutput<boolean>>;

/**
 * Yields the turn that `read` reads, and stops the reader when the send fails or the caller leaves. A repeated send
 * reads with the reader that `repeated` gives instead.
 */
async function* turnOutputs(
  update: WorkflowUpdateHandle<TurnOutcome>,
  read: TurnReader,
  repeated?: Promise<TurnReader | undefined>,
  signal?: AbortSignal,
): AsyncGenerator<SessionOutput<boolean>> {
  type Failure = { error: unknown };
  type Repeat = { read: TurnReader };
  const reader = (read: TurnReader) => read(signal === undefined ? reading.signal : AbortSignal.any([reading.signal, signal]));
  let reading = new AbortController();
  let outputs = reader(read);
  const stop = () => {
    reading.abort();
    void outputs.return(undefined).catch(() => undefined);
  };
  const failed: Promise<Failure | undefined> = update.result().then(
    () => undefined,
    (error: unknown) => ({ error: refusal(error) })
  );
  const never = new Promise<never>(() => {});
  let repeat = (repeated ?? never).then((read): Promise<never> | Repeat => (read === undefined ? never : { read }));
  try {
    while (true) {
      const next = outputs.next();
      const failureOrNext = async (): Promise<IteratorResult<SessionOutput<boolean>> | Failure> => (await failed) ?? (await next);
      const first = await Promise.race<IteratorResult<SessionOutput<boolean>> | Failure | Repeat>([next, failureOrNext(), repeat]);
      if ("read" in first) {
        stop();
        reading = new AbortController();
        outputs = reader(first.read);
        repeat = never;
        continue;
      }
      if ("error" in first) throw first.error;
      if (first.done) {
        signal?.throwIfAborted();
        const failure = await failed;
        if (failure !== undefined) throw failure.error;
        return;
      }
      yield first.value;
    }
  } finally {
    stop();
  }
}

function messageInput(options: SendMessageOptions<boolean>): MessageInput {
  const clientTools = options.clientTools === undefined ? undefined : clientToolDeclarations(options.clientTools);
  return {
    id: options.deliveryId ?? randomUUID(),
    text: options.text,
    ...((options.approvals || clientTools !== undefined) && { interactionTransport: "direct" as const }),
    ...(clientTools !== undefined && { clientTools }),
    ...(options.context !== undefined && { context: options.context }),
    ...(options.ephemeralContext !== undefined && { ephemeralContext: options.ephemeralContext }),
    ...(options.turnPolicy !== undefined && { turnPolicy: options.turnPolicy }),
    ...(options.files !== undefined && { files: options.files }),
    ...(options.auth != null && { auth: options.auth }),
    ...(options.history !== undefined && { history: options.history }),
    ...(options.outputSchema !== undefined && { outputSchema: options.outputSchema }),
    ...(options.replyTo !== undefined && { replyTo: options.replyTo }),
  };
}

function startMessage(client: Client, workflowId: string, options: SendMessageOptions<boolean>, message: MessageInput) {
  return client.workflow.startUpdateWithStart<Workflow, TurnOutcome, [MessageInput]>(MESSAGE_UPDATE, {
    args: [message],
    updateId: message.id,
    waitForStage: "ACCEPTED",
    startWorkflowOperation: new WithStartWorkflowOperation(SESSION_WORKFLOW, {
      workflowId,
      taskQueue: options.taskQueue ?? DEFAULT_TASK_QUEUE,
      args: [{ agent: options.agent } satisfies SessionInput],
      workflowIdConflictPolicy: "USE_EXISTING",
    }),
  });
}

/** Starts or resumes the session and streams output until the turn finishes or pauses for a question. */
export function sendMessage<IncludeSources extends boolean = false>(
  client: Client, options: SendMessageOptions<IncludeSources>,
): AsyncGenerator<SessionOutput<IncludeSources>>;
// Keep Parameters<typeof sendMessage> and ReturnType<typeof sendMessage> on the default stream.
export function sendMessage(client: Client, options: SendMessageOptions): AsyncGenerator<SessionOutput>;
export async function* sendMessage(client: Client, options: SendMessageOptions<boolean>): AsyncGenerator<SessionOutput<boolean>> {
  const workflowId = sessionWorkflowId(options);
  const stream = WorkflowStreamClient.create(client, workflowId);
  const message = messageInput(options);

  const { offset, update } = await beforeAbort(client, options.signal, async () => {
    const description = await client.workflow.getHandle(workflowId).describe().catch(ignoreNotFound);
    const offset = description?.status.name === "RUNNING" ? await stream.getOffset() : 0;
    options.signal?.throwIfAborted();
    return { offset, update: await startMessage(client, workflowId, options, message) };
  });
  let begun = false;
  const mine = (event: SessionEvent) =>
    ((event.type === "message.user" || event.type === "message.reply") && event.id === message.id) ||
    (event.type === "response.submitted" && event.deliveryId === message.id);
  const begins = (event: SessionEvent) => (begun ||= mine(event));
  const readFrom = (from: number): TurnReader => (signal) =>
    readTurn(client, workflowId, from, begins, options, signal, message.id, update.workflowRunId);
  // A repeated ID gets the first send's outcome while its message is before `offset` or gone with an earlier run.
  // A new message is in the stream before its outcome, so a reader that lags behind still reads its turn. A failed
  // Query counts as no message, so the outcome is never lost. A message that submitMessage admitted has no outcome:
  // its turn is read from its message, or from `offset` while the message waits to start it.
  const repeated = options.deliveryId === undefined ? undefined : update.result().then(
    async (outcome): Promise<TurnReader | undefined> => {
      if (begun) return undefined;
      const admitted = outcome.type === "admitted";
      const at = await streamOffsetOf(client, workflowId, admitted ? 0 : offset, message.id, mine).catch(() => undefined);
      if (admitted) return at === undefined || at >= offset ? undefined : readFrom(at);
      if (at !== undefined) return undefined;
      const event = outcomeEvent(outcome);
      return async function* () { yield event; };
    },
    () => undefined,
  );
  yield* turnOutputs(update, readFrom(offset), repeated, options.signal);
}

/** Durably admits a message and releases its Update slot before the turn completes. */
export async function submitMessage(client: Client, options: SendMessageOptions): Promise<{ deliveryId: string }> {
  const message = { ...messageInput(options), admissionOnly: true as const };
  const update = await startMessage(client, sessionWorkflowId(options), options, message);
  await update.result().catch((error: unknown) => { throw refusal(error); });
  return { deliveryId: message.id };
}

/** Reads a turn through its next pause or terminal event, starting at a durable stream offset. */
export function streamTurn<IncludeSources extends boolean = false>(
  client: Client, ref: SessionRef, offset: number, deliveryId?: string, options?: SourceOptions<IncludeSources>,
): AsyncGenerator<SessionOutput<IncludeSources>>;
export function streamTurn(client: Client, ref: SessionRef, offset: number, deliveryId?: string): AsyncGenerator<SessionOutput>;
export async function* streamTurn(
  client: Client, ref: SessionRef, offset: number, deliveryId?: string, options: SourceOptions<boolean> = {},
): AsyncGenerator<SessionOutput<boolean>> {
  const begins = deliveryId === undefined ? undefined : (event: SessionEvent) =>
    ((event.type === "message.user" || event.type === "message.reply") && event.id === deliveryId) ||
    (event.type === "response.submitted" && event.deliveryId === deliveryId);
  const workflowId = sessionWorkflowId(ref);
  for (let begun = false, read: string | undefined; !begun;) {
    const { runId } = await beforeAbort(client, options.signal, () => client.workflow.getHandle(workflowId).describe());
    if (runId === read) return;
    read = runId;
    for await (const output of readTurn(client, workflowId, offset, begins, options, options.signal, deliveryId, runId)) {
      begun = true;
      yield output;
    }
    options.signal?.throwIfAborted();
  }
}

/** Returns the current durable stream offset. Capture it before submitting a response. */
export function sessionStreamOffset(client: Client, ref: SessionRef): Promise<number> {
  return WorkflowStreamClient.create(client, sessionWorkflowId(ref)).getOffset();
}

export async function emitData(
  client: Client, options: SessionRef & EmitDataInput["data"] & Pick<EmitDataInput, "auth">,
): Promise<void> {
  const data = sessionData(options);
  const handle = client.workflow.getHandle(sessionWorkflowId(options));
  try {
    const { raw, status } = await handle.describe();
    const firstExecutionRunId = raw.workflowExecutionInfo?.firstRunId;
    if (status.name !== "RUNNING") throw new SessionNotActiveError();
    if (!firstExecutionRunId) throw new Error("Temporal did not return the first execution run ID.");
    await handle.executeUpdate<void, [EmitDataInput]>(EMIT_DATA_UPDATE, {
      args: [{ data, firstExecutionRunId, ...(options.auth !== undefined && { auth: options.auth }) }],
    });
  } catch (error) {
    if (error instanceof WorkflowNotFoundError ||
        (error instanceof WorkflowUpdateFailedError && error.cause instanceof ApplicationFailure && error.cause.type === "SessionNotActive")) {
      throw new SessionNotActiveError();
    }
    throw refusal(error);
  }
}

/** Lists open interactions without using a Temporal Update slot. */
export function pendingInteractions(client: Client, ref: SessionRef, auth?: SessionAuthContext | null): Promise<PendingInteraction[]> {
  return client.workflow.getHandle(sessionWorkflowId(ref))
    .query<PendingInteraction[], [auth?: SessionAuthContext | null]>(PENDING_INTERACTIONS_QUERY, ...(auth === undefined ? [] : [auth]));
}

/** Submits a batch using a verified backend identity, then returns after the decisions are recorded. */
export async function respond(
  client: Client, options: SessionRef & Omit<RespondInput, "deliveryId"> & { deliveryId?: string }
): Promise<RespondReceipt> {
  if (!identified(options.auth)) throw new Error("An identified responder is required.");
  const input = {
    deliveryId: options.deliveryId ?? randomUUID(), answers: options.answers, auth: options.auth,
    ...(options.ephemeralContext !== undefined && { ephemeralContext: options.ephemeralContext }),
  };
  const updateId = "respond_" + createHash("sha256").update(JSON.stringify([input.deliveryId, responseSignature(input)])).digest("hex");
  return client.workflow.getHandle(sessionWorkflowId(options))
    .executeUpdate<RespondReceipt, [RespondInput]>(RESPOND_UPDATE, { args: [input], updateId });
}

/** Generate and retain one claim per client instance and interaction. */
export { createToolClaim };

type ToolClaimOptions = SessionRef & { interactionId: string; claim: string; auth: SessionAuthContext };

function claimInput({ interactionId, claim, auth }: ToolClaimOptions): ClaimToolInput {
  if (!identified(auth)) throw new Error("An identified requester is required.");
  if (!CLIENT_TOOL_CLAIM_HEX.test(claim)) throw new Error("A client tool claim must be 32 random bytes encoded as lowercase hex.");
  return { interactionId, digest: createHash("sha256").update(claim).digest("hex"), auth };
}

/** Claim a pending tool before executing any work for it. Identical retries keep the same claim. */
export async function claimTool(client: Client, options: ToolClaimOptions): Promise<ClientToolReceipt> {
  const input = claimInput(options);
  const updateId = "claim_" + createHash("sha256")
    .update(JSON.stringify([input.interactionId, input.digest, principalTuple(input.auth)])).digest("hex");
  return client.workflow.getHandle(sessionWorkflowId(options))
    .executeUpdate<ClientToolReceipt, [ClaimToolInput]>(CLAIM_TOOL_UPDATE, { args: [input], updateId });
}

/** Submit one output or error under the claim. An invalid output leaves the call pending. */
export async function submitToolResult(client: Client, options: ToolClaimOptions & ClientToolResult): Promise<ClientToolReceipt> {
  const claim = claimInput(options);
  const kind = clientToolResultKind(options);
  if (kind === undefined) {
    throw new Error("Provide exactly one output or nonempty error.");
  }
  const result: SubmitToolResultInput = kind === "output"
    ? { ...claim, output: clientJson(options.output, "Client tool output", undefined, true).value }
    : { ...claim, error: clientJson(options.error, "Client tool error", undefined, true).value as string };
  return client.workflow.getHandle(sessionWorkflowId(options))
    .executeUpdate<ClientToolReceipt, [SubmitToolResultInput]>(SUBMIT_TOOL_RESULT_UPDATE, { args: [result] });
}

/** Answers a pending question and streams the resumed turn. Stale question IDs are rejected. */
export function answerQuestion<IncludeSources extends boolean = false>(
  client: Client, options: AnswerQuestionOptions<IncludeSources>,
): AsyncGenerator<SessionOutput<IncludeSources>>;
export function answerQuestion(client: Client, options: AnswerQuestionOptions): AsyncGenerator<SessionOutput>;
export async function* answerQuestion(client: Client, options: AnswerQuestionOptions<boolean>): AsyncGenerator<SessionOutput<boolean>> {
  const workflowId = sessionWorkflowId(options);
  const stream = WorkflowStreamClient.create(client, workflowId);
  const { offset, update } = await beforeAbort(client, options.signal, async () => {
    const offset = await stream.getOffset();
    options.signal?.throwIfAborted();
    const update = await client.workflow
      .getHandle(workflowId)
      .startUpdate<TurnOutcome, [AnswerInput]>(ANSWER_UPDATE, {
        args: [{
          callId: options.callId,
          answer: options.answer,
          ...(options.auth !== undefined && { auth: options.auth }),
        }],
        waitForStage: "ACCEPTED",
      });
    return { offset, update };
  });
  const read: TurnReader = (signal) =>
    readTurn(client, workflowId, offset, undefined, options, signal, undefined, update.workflowRunId);
  yield* turnOutputs(update, read, undefined, options.signal);
}

/**
 * Acknowledges cancellation of the targeted turn immediately. Follow the stream for the terminal
 * outcome.
 */
export async function cancelTurn(client: Client, options: SessionRef & CancelInput): Promise<CancelResult> {
  return await client.workflow
    .getHandle(sessionWorkflowId(options))
    .executeUpdate<CancelResult, [CancelInput]>(CANCEL_UPDATE, {
      args: [{ ...(options.turnId !== undefined && { turnId: options.turnId }), ...(options.auth !== undefined && { auth: options.auth }) }],
    });
}

export async function withdrawMessage(client: Client, options: SessionRef & WithdrawInput): Promise<WithdrawResult> {
  return await client.workflow
    .getHandle(sessionWorkflowId(options))
    .executeUpdate<WithdrawResult, [WithdrawInput]>(WITHDRAW_UPDATE, {
      args: [{ deliveryId: options.deliveryId, ...(options.auth !== undefined && { auth: options.auth }) }],
    });
}

/**
 * Cancels any active turn and clears its conversation while preserving the session, channel, and
 * sandbox.
 */
export async function clearSession(client: Client, ref: SessionRef & Pick<CancelInput, "auth">): Promise<void> {
  const handle = client.workflow.getHandle(sessionWorkflowId(ref));
  if (ref.auth === undefined) await handle.executeUpdate<void, []>(CLEAR_UPDATE);
  else await handle.executeUpdate<void, [Pick<CancelInput, "auth">]>(CLEAR_UPDATE, { args: [{ auth: ref.auth }] });
}

export async function getTurnState(client: Client, ref: SessionRef): Promise<ActiveTurnSnapshot> {
  const handle = client.workflow.getHandle(sessionWorkflowId(ref));
  return (await handle.query<ActiveTurnSnapshot>(TURN_STATE_QUERY).catch(ignoreNotFound)) ?? { status: "idle" };
}

export async function compactSession(client: Client, ref: SessionRef & Pick<CompactInput, "auth">): Promise<void> {
  await client.workflow.getHandle(sessionWorkflowId(ref)).executeUpdate<void, [CompactInput]>(COMPACT_UPDATE, {
    args: [{ auth: ref.auth }],
  });
}

/** The session's conversation so far, as AI SDK messages. */
export const getMessages = (client: Client, ref: SessionRef) =>
  client.workflow.getHandle(sessionWorkflowId(ref)).query<ModelMessage[]>(MESSAGES_QUERY);

/** Reads the recorded sandbox state without opening it. */
export const getSandboxState = (client: Client, ref: SessionRef) =>
  client.workflow.getHandle(sessionWorkflowId(ref)).query<SessionSandboxState | null>(SANDBOX_STATE_QUERY);

const END_SESSION_GRACE_MS = 30_000;

/** Ends the current session and cleans up its sandbox. Reusing the session ID starts a new conversation. */
export async function endSession(client: Client, ref: SessionRef): Promise<void> {
  const handle = client.workflow.getHandle(sessionWorkflowId(ref));
  // Termination stops a workflow without running its cleanup. Cancellation runs it.
  await handle.cancel().catch(ignoreNotFound);
  let timer: NodeJS.Timeout | undefined;
  const closed = await Promise.race([
    handle.result().then(
      () => true,
      () => true
    ),
    new Promise<false>((resolve) => {
      timer = setTimeout(() => resolve(false), END_SESSION_GRACE_MS);
    }),
  ]);
  clearTimeout(timer);
  if (!closed) await handle.terminate("Session ended").catch(ignoreNotFound);
}

export type { ChildOpened } from "./execution/tasks/types.js";
export type { TaskReadCursor, TaskSnapshot } from "./subagents/read.js";

/** Reads recent events without subscribing to the child's stream. */
export function readTask(client: Client, options: SessionRef & { taskId: string; auth?: MessageInput["auth"]; cursor?: TaskReadCursor }) {
  return readTaskSnapshot(client, sessionWorkflowId(options), {
    taskId: options.taskId,
    ...(options.cursor !== undefined && { cursor: options.cursor }),
    owner: taskOwner(options.auth ?? null),
  });
}

/** Follows a child from a recorded child.opened event. Resume at the last offset plus one. */
export async function* followTask(
  client: Client,
  options: SessionRef & { child: ChildOpened; auth?: MessageInput["auth"]; offset?: number },
): AsyncGenerator<{ offset: number; event: PublishedEvent | ModelOutput }> {
  const { child, offset = 0 } = options;
  if (!Number.isSafeInteger(offset) || offset < 0) throw new Error("A task stream offset must be a non-negative integer.");
  const { binding } = await boundTask(client, sessionWorkflowId(options), {
    callId: child.owner.callId, childId: child.sessionId, owner: taskOwner(options.auth ?? null),
  });
  const decoder = new TextDecoder();
  for await (const item of readSessionStream(client, binding.workflowId, [EVENTS_TOPIC, MODEL_TOPIC], offset)) {
    const event = item.topic === MODEL_TOPIC ? modelOutput(item.data, decoder) : item.data as PublishedEvent;
    if (event !== undefined) yield { offset: item.offset, event };
  }
}
