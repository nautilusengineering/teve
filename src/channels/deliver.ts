import { taskFact } from "./task-facts.js";
import type { DynamicChannel } from "../define.js";
import { assertJsonBudget, DynamicDefinitionError, plainJson } from "../dynamic-step.js";
import { MODEL_RESTART, MODEL_TOPIC, type PublishedEvent as TeveEvent } from "../types.js";
import type { JsonValue } from "../vendor/eve/protocol/session-events/json.js";
import type { SessionEvent as EveEvent } from "../vendor/eve/protocol/session-event.js";
import type { CommitLine, ErrorInfo, StoredLine } from "../vendor/eve/protocol/session-events/envelope.js";
import { emptySessionView, foldLine } from "../vendor/eve/protocol/session-projection/fold.js";
import { snapshotOf } from "../vendor/eve/protocol/session-projection/session-view.js";
import type { SessionView as Tables } from "../vendor/eve/protocol/session-projection/tables.js";
import type { Answer } from "../vendor/eve/shared/input.js";
import type { MessageContent } from "../vendor/eve/shared/message-content.js";
import type {
  ChannelDefinition,
  ChannelEventContext,
  ChannelSession,
  CommittedLine,
  SessionAuthContext,
} from "./shims/channel.js";

export interface ChannelRecord {
  name: string;
  state?: unknown;
  tables?: unknown;
  offset: number;
  auth?: SessionAuthContext | null;
}

export interface ChannelInput {
  name: string;
  state?: unknown;
  auth?: SessionAuthContext | null;
}

export interface StreamItem {
  topic: string;
  data: unknown;
  offset: number;
}

export interface SegmentInput {
  sessionId: string;
  channel: ChannelRecord;
  turnId: string;
  /**
   * The IDs of the messages that start the turn. The reader skips to the
   * first of them. Absent after a question, where the read starts at the exact place.
   */
  begins?: string[];
}

export type SegmentResult = Pick<ChannelRecord, "state" | "tables" | "offset">;

export type SegmentCheckpoint = SegmentResult & { begun: boolean };

const HANDLER_TIMEOUT_MS = 60_000;

export const textOf = (message: MessageContent | undefined): string =>
  typeof message === "string"
    ? message
    : (message ?? []).flatMap((part) => (part.type === "text" ? [part.text] : [])).join("\n");

const sessionOf = (input: { sessionId: string; turnId: string }, auth: SessionAuthContext | null): ChannelSession => ({
  id: input.sessionId,
  auth: { current: auth, initiator: auth },
  turn: { id: input.turnId, sequence: 0 },
});

/** eve's tables use objects with no prototype. JSON gives them one back, so this takes it away again. */
function restoreTables(saved: unknown): Tables {
  const tables = emptySessionView() as unknown as Record<string, unknown>;
  for (const [name, value] of Object.entries((saved ?? {}) as Record<string, unknown>)) {
    const empty = tables[name];
    tables[name] =
      typeof empty === "object" && empty !== null && Object.getPrototypeOf(empty) === null
        ? Object.assign(Object.create(null) as object, value)
        : value;
  }
  return tables as unknown as Tables;
}

type AnyDefinition = ChannelDefinition<any, any>;

const initialState = (definition: AnyDefinition): Record<string, unknown> =>
  structuredClone((definition.state ?? {}) as Record<string, unknown>);

async function channelContext(definition: AnyDefinition, state: Record<string, unknown>, session: ChannelSession) {
  const context = { ...(definition.context?.(state, { session }) as object | undefined), state, session };
  // A Chat SDK bot connects its adapters on its first webhook. A worker that
  // restarted has served no webhook, so connect them here.
  await (context as { bot?: { initialize?: () => Promise<void> } }).bot?.initialize?.();
  return context;
}

export function projectDynamicChannel(
  definition: AnyDefinition | undefined,
  channel: Pick<ChannelRecord, "name" | "state"> | undefined,
  scheduled: boolean,
): DynamicChannel {
  if (channel === undefined) return { name: null, kind: scheduled ? "schedule" : "unknown", metadata: {} };
  const raw: unknown = definition?.metadata?.(channel.state ?? definition.state ?? {}) ?? {};
  if (typeof raw !== "object" || raw === null || Array.isArray(raw)) {
    throw new DynamicDefinitionError("Dynamic channel metadata must be a JSON object.");
  }
  const { audience: _audience, credentials: _credentials, ...projected } = raw as Record<string, unknown>;
  const metadata = plainJson(projected, "Dynamic channel metadata") as DynamicChannel["metadata"];
  assertJsonBudget(metadata, 32 * 1024, "Dynamic channel metadata");
  const kind: DynamicChannel["kind"] = channel.name === "eve" && definition === undefined ? "http" : `channel:${channel.name}`;
  return { name: channel.name, kind, metadata };
}

export async function receiveDelivery(
  definition: AnyDefinition,
  input: {
    sessionId: string;
    turnId: string;
    channel: ChannelRecord;
    delivery: { message?: string; answers?: readonly Answer[]; state?: unknown };
    auth: SessionAuthContext | null;
  }
): Promise<{ state: unknown; message?: string }> {
  const state = {
    ...((input.channel.state as Record<string, unknown> | undefined) ?? initialState(definition)),
    ...(input.delivery.state as Record<string, unknown> | undefined),
  };
  const context = await channelContext(definition, state, sessionOf(input, input.auth));
  const replacement = await definition.deliver?.(input.delivery as never, context as never);
  const delivered = (replacement ?? input.delivery) as { message?: MessageContent };
  return { state, ...(delivered.message !== undefined ? { message: textOf(delivered.message) } : {}) };
}

interface ModelPart {
  type: string;
  id?: string;
  delta?: string;
  finishReason?: { unified?: string } | string;
}

export function translator(input: SegmentInput, tables: Tables) {
  const { turnId } = input;
  const scope = { turnId };
  let published: number | undefined;
  const commit = (...facts: EveEvent[]): CommitLine<EveEvent> => ({
    at: new Date(published ?? Date.now()).toISOString(),
    facts,
  });
  let step = 0;
  let parts = new Map<string, { partId: string; text: string }>();
  // The parts of attempts that started over. The retry's text parts take their part IDs in order.
  let restarted: { partId: string; text: string }[] = [];
  // Readers show a dead attempt's text in these parts until a fact completes them.
  const retired = new Set<string>();
  // A model call ended with tool calls. A retry can still replace it, so its narration waits for what comes next.
  let finished = false;
  let begun = input.begins === undefined;
  const startedTasks = new Map<string, string>();

  const narration = (): EveEvent[] =>
    [...parts.values()]
      .filter((part) => part.text !== "")
      .map((part): EveEvent => ({
        type: "content.completed",
        scope,
        data: { partId: part.partId, kind: "text", value: part.text, phase: "narration" },
      }));

  const settleQuestion = (callId: string, output: unknown, failed?: string): EveEvent[] => {
    const row = tables.interactions[callId];
    if (row === undefined || row.status !== "open") return [];
    const answer = (output as { status?: string; answer?: string } | null)?.status === "answered"
      ? (output as { answer: string }).answer
      : undefined;
    const option = row.request.options?.find((candidate) => candidate.id === answer || candidate.label === answer);
    return [
      {
        type: "interaction.settled",
        scope,
        data:
          answer !== undefined
            ? { interactionId: callId, outcome: "accepted", response: option ? { optionId: option.id } : { text: answer } }
            : failed !== undefined
              ? { interactionId: callId, outcome: "failed", reason: failed }
              : { interactionId: callId, outcome: "withdrawn", reason: "superseded-by-message" },
      },
    ];
  };

  // The next delivery knows nothing of the retired parts, so whatever ends or pauses this one completes them, with the
  // text the retry streamed into them. A reply holds its step's whole text, so beside one they end empty.
  const retire = (reply: readonly string[] = []): EveEvent[] => {
    const streamed = new Map([...parts.values()].map(({ partId, text }) => [partId, text]));
    const facts = [...retired]
      .filter((partId) => !reply.includes(partId))
      .map((partId): EveEvent => {
        const value = reply.length > 0 ? "" : (streamed.get(partId) ?? "");
        return { type: "content.completed", scope, data: { partId, kind: "text", value, phase: "narration" } };
      });
    retired.clear();
    return facts;
  };

  const endStep = (): CommitLine<EveEvent>[] => {
    if (!finished) return [];
    finished = false;
    const facts = narration();
    for (const { partId } of parts.values()) retired.delete(partId);
    parts = new Map();
    restarted = [];
    step += 1;
    return facts.length > 0 ? [commit(...facts)] : [];
  };

  const modelDecoder = new TextDecoder();
  const lines = (item: StreamItem): { lines: StoredLine<EveEvent, EveEvent>[]; ends: boolean } => {
    published = item.topic === MODEL_TOPIC ? undefined : (item.data as TeveEvent).at;
    if (item.topic === MODEL_TOPIC && !begun) return { lines: [], ends: false };
    const part =
      item.topic === MODEL_TOPIC ? (JSON.parse(modelDecoder.decode(item.data as Uint8Array)) as ModelPart) : undefined;
    if (part?.type === MODEL_RESTART) {
      // The retry keeps the dead attempt's part IDs, also from a provider that gives each attempt new ones, such
      // as OpenAI's Responses API. A chat thread then edits its message to the retry's text instead of keeping two.
      finished = false;
      restarted = [...parts.values(), ...restarted].map(({ partId }) => ({ partId, text: "" }));
      for (const { partId } of restarted) retired.add(partId);
      parts = new Map();
      return { lines: [], ends: false };
    }
    // A failed attempt can stream an error after its finish, and its retry publishes its restart before its other
    // parts, so any other part or event keeps a finished call. A Claude Code turn can stream several model messages
    // with no stream-start or event between them.
    const ended = part?.type === "error" ? [] : endStep();
    const next = part === undefined ? eventLines(item.data as TeveEvent) : modelLines(part);
    return ended.length === 0 ? next : { lines: [...ended, ...next.lines], ends: next.ends };
  };

  const modelLines = (part: ModelPart): { lines: StoredLine<EveEvent, EveEvent>[]; ends: boolean } => {
    if (part.type === "text-delta" && part.id !== undefined && part.delta) {
      const known = parts.get(part.id) ?? restarted.shift();
      const text = known ?? { partId: `${turnId}:${step}:${part.id}`, text: "" };
      text.text += part.delta;
      parts.set(part.id, text);
      const data = { partId: text.partId, delta: part.delta, ...(known === undefined && { kind: "text" }) };
      return { lines: [{ progress: { type: "content.delta", scope, data } }], ends: false };
    }
    if (part.type === "finish") {
      const reason = typeof part.finishReason === "string" ? part.finishReason : part.finishReason?.unified;
      finished = reason === "tool-calls";
    }
    return { lines: [], ends: false };
  };

  const eventLines = (event: TeveEvent): { lines: StoredLine<EveEvent, EveEvent>[]; ends: boolean } => {
    if (!begun) {
      if (event.type !== "message.user" || event.id === undefined || !input.begins?.includes(event.id)) {
        return { lines: [], ends: false };
      }
      begun = true;
      const started: EveEvent = {
        type: "turn.started",
        scope,
        data: { turnId, cause: { deliveryId: event.id }, follows: null },
      };
      return { lines: [commit(started)], ends: false };
    }

    const taskId = event.type === "child.opened" ? startedTasks.get(event.owner.callId) : undefined;
    const fact = taskFact(event, taskId === undefined ? scope : { ...scope, taskId });
    if (fact !== undefined) {
      if (event.type === "call.started" && event.taskId !== undefined) startedTasks.set(event.callId, event.taskId);
      return { lines: [commit(fact)], ends: false };
    }
    switch (event.type) {
      case "call.requested":
      case "call.started":
      case "call.settled":
      case "interaction.opened":
      case "interaction.settled":
      case "response.submitted":
      case "response.admitted":
      case "response.settled":
      case "turn.paused": {
        const { type, at: _at, ...data } = event;
        const paused = type === "turn.paused";
        return { lines: [commit(...(paused ? retire() : []), { type, scope, data } as EveEvent)], ends: paused };
      }
      case "call.progress": {
        const { callId, output } = event;
        return { lines: [{ progress: { type: "call.progress", scope, data: { callId, output: output as JsonValue } } }], ends: false };
      }
      case "tool.call":
        if (event.channelProjected) return { lines: [], ends: false };
        return {
          lines: [
            commit(
              {
                type: "call.requested",
                scope,
                data: {
                  callId: event.callId,
                  owner: { turnId },
                  capability: { kind: "tool", name: event.tool },
                  input: event.input as never,
                },
              },
              ...(event.delegated ? [] : [{ type: "call.started" as const, scope, data: { callId: event.callId } }])
            ),
          ],
          ends: false,
        };
      case "question.asked":
        return {
          lines: [
            commit(
              {
                type: "interaction.opened",
                scope,
                data: {
                  interactionId: event.callId,
                  subject: { callId: event.callId },
                  request: { kind: "question", ...event.question } as never,
                },
              },
              ...retire(),
              { type: "turn.paused", scope, data: { turnId, awaiting: [{ interactionId: event.callId }] } }
            ),
          ],
          ends: true,
        };
      case "signin.asked": {
        const { type: _type, attemptId, name, callId: _call, tool: _tool, principalId, ...challenge } = event;
        return {
          lines: [
            commit(
              {
                type: "interaction.opened",
                scope,
                data: {
                  interactionId: attemptId,
                  subject: { turnId },
                  request: {
                    kind: "sign-in",
                    prompt: event.instructions ?? `Authorization required for ${name}`,
                    ...(event.url !== undefined && { link: { url: event.url } }),
                    signIn: { name, ...challenge },
                  },
                  ...(principalId !== undefined && { audience: { principalIds: [principalId] } }),
                },
              },
              ...retire(),
              { type: "turn.paused", scope, data: { turnId, awaiting: [{ interactionId: attemptId }] } }
            ),
          ],
          ends: true,
        };
      }
      case "signin.settled": {
        if (tables.interactions[event.attemptId]?.status !== "open") return { lines: [], ends: false };
        const { attemptId: interactionId, outcome, reason } = event;
        const data = { interactionId, outcome, ...(reason !== undefined && { reason }) };
        return { lines: [commit({ type: "interaction.settled", scope, data })], ends: false };
      }
      case "tool.result":
        if (event.channelProjected || startedTasks.has(event.callId)) return { lines: [], ends: false };
        return {
          lines: [
            commit(...settleQuestion(event.callId, event.output), {
              type: "call.settled",
              scope,
              data: { callId: event.callId, outcome: "completed", output: event.output as never },
            }),
          ],
          ends: false,
        };
      case "tool.error": {
        if (event.channelProjected || startedTasks.has(event.callId)) return { lines: [], ends: false };
        const error: ErrorInfo = { code: "TOOL_FAILED", message: event.message };
        return {
          lines: [
            commit(...settleQuestion(event.callId, undefined, event.message), {
              type: "call.settled",
              scope,
              data: { callId: event.callId, outcome: "failed", error },
            }),
          ],
          ends: false,
        };
      }
      case "turn.end": {
        const facts: EveEvent[] = [];
        const reply: string[] = [];
        if (event.text !== "") {
          // The reply takes its text from the session, not from the pieces that streamed. A
          // retry of this activity starts in the middle of the stream and still posts all of it.
          const partId = [...parts.values()].at(-1)?.partId ?? `${turnId}:${step}:reply`;
          reply.push(partId);
          facts.push({
            type: "content.completed",
            scope,
            data: { partId, kind: "text", value: event.text, phase: "reply" },
          });
        }
        facts.push(...retire(reply), { type: "turn.settled", scope, data: { turnId, outcome: "completed", reply } });
        return { lines: [commit(...facts)], ends: true };
      }
      case "turn.error":
        return {
          lines: [
            commit(...retire(), {
              type: "turn.settled",
              scope,
              data: { turnId, outcome: "failed", error: { code: "TURN_FAILED", message: event.message } },
            }),
          ],
          ends: true,
        };
      case "turn.cancelled": {
        const waited = Object.values(tables.interactions).filter((row) => row.status === "open");
        const ran = Object.values(tables.calls).filter(
          (row) => row.status !== "settled" && "turnId" in row.owner && row.owner.turnId === turnId
        );
        return {
          lines: [
            commit(
              ...waited.map((row): EveEvent => ({
                type: "interaction.settled",
                scope,
                data: { interactionId: row.interactionId, outcome: "interrupted", reason: "Cancelled." },
              })),
              ...ran.map((row): EveEvent => ({
                type: "call.settled",
                scope,
                data: { callId: row.callId, outcome: "interrupted", reason: "turn-cancelled" },
              })),
              ...retire(),
              {
                type: "turn.settled",
                scope,
                data: { turnId, outcome: "cancelled", ...(event.id !== undefined && { cause: { deliveryId: event.id } }) },
              }
            ),
          ],
          ends: true,
        };
      }
      default:
        return { lines: [], ends: false };
    }
  };

  return { lines };
}

export async function* sessionEvents(input: SegmentInput, items: AsyncIterable<StreamItem>): AsyncGenerator<EveEvent> {
  const tables = restoreTables(input.channel.tables);
  const translate = translator(input, tables);
  for await (const item of items) {
    const { lines, ends } = translate.lines(item);
    for (const line of lines) {
      foldLine(tables, line as StoredLine, tables.position);
      if ("progress" in line) yield line.progress;
      else yield* line.facts;
    }
    if (ends) return;
  }
}

export async function deliverSegment(
  definition: AnyDefinition,
  input: SegmentInput,
  items: AsyncIterable<StreamItem>,
  checkpoint: (reached: SegmentCheckpoint) => void = () => undefined
): Promise<SegmentResult> {
  const state = (input.channel.state as Record<string, unknown> | undefined) ?? initialState(definition);
  const tables = restoreTables(input.channel.tables);
  const session = sessionOf(input, input.channel.auth ?? null);
  const channel = await channelContext(definition, state, session);
  const translate = translator(input, tables);
  const events = (definition.events ?? {}) as Record<
    string,
    ((event: unknown, ctx: ChannelEventContext<unknown>) => void | Promise<void>) | undefined
  >;
  const background: Promise<unknown>[] = [];

  const within = async (work: void | Promise<void>, name: string) => {
    let timer: NodeJS.Timeout | undefined;
    const late = new Promise<never>((_resolve, reject) => {
      timer = setTimeout(
        () => reject(new Error(`The channel's handler for ${name} took more than ${HANDLER_TIMEOUT_MS / 1000} seconds.`)),
        HANDLER_TIMEOUT_MS
      );
    });
    try {
      await Promise.race([work, late]);
    } finally {
      clearTimeout(timer);
    }
  };

  const run = async (line: StoredLine<EveEvent, EveEvent>) => {
    const position = tables.position;
    foldLine(tables, line as StoredLine, position);
    const context = (index: number): ChannelEventContext<unknown> => ({
      channel,
      session,
      position: { line: position, index },
      view: snapshotOf(tables),
      waitUntil: (task) => void background.push(task.catch(() => undefined)),
    });
    if ("progress" in line) {
      await within(events[line.progress.type]?.(line.progress, context(0)), line.progress.type);
      return;
    }
    for (const [index, fact] of line.facts.entries()) {
      await within(events[fact.type]?.(fact, context(index)), fact.type);
    }
    await within(events.committed?.(line as CommittedLine, context(line.facts.length)), "committed");
  };

  let offset = input.channel.offset;
  let ended = false;
  let begun = input.begins === undefined;
  for await (const item of items) {
    const { lines, ends } = translate.lines(item);
    for (const line of lines) await run(line);
    offset = item.offset + 1;
    begun ||= lines.length > 0;
    ended = ends && lines.some((line) => "facts" in line && line.facts.some((fact) => fact.type === "turn.settled"));
    checkpoint({ state, tables: ended ? undefined : tables, offset, begun });
    if (ends) break;
  }
  if (background.length > 0) {
    let timer: ReturnType<typeof setTimeout> | undefined;
    await Promise.race([
      Promise.all(background),
      new Promise<void>((resolve) => {
        timer = setTimeout(resolve, 30_000);
        timer.unref?.();
      }),
    ]).finally(() => clearTimeout(timer));
  }
  return { state, tables: ended ? undefined : tables, offset };
}
