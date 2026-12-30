import { inWorkflowContext, patched } from "@temporalio/workflow";
import { estimateFilePartTokens } from "./compaction-media.js";
import { isObject, isPlainRecord } from "./vendor/eve/shared/guards.js";
import { artifactLabel, toolMediaHandle } from "./tool-media-ref.js";
import { utf8Length } from "./shared.js";
// Adapted from harness/compaction/{config,engine,prompt}.ts and harness/token-estimate.ts in
// vercel/eve@b6b7c560488d.
// Copyright 2026 Vercel, Inc., Apache-2.0; see src/vendor/eve/LICENSE.
import type { ModelMessage } from "ai";
import type { ModelReasoning } from "./define.js";

export const DEFAULT_COMPACTION_THRESHOLD = 0.9;
export const UNKNOWN_WINDOW_THRESHOLD = 100_000;
const TARGET_SHARE = 0.5;
const RECENT_WINDOW_SIZE = 10;
const KEPT_TAIL_TOKENS = 20_000;
const DEFAULT_ESTIMATE_RATIO = 1.6;
const PAYLOAD_LIMIT = 2_000;
const COMPACT_PAYLOAD_LIMIT = 280;
const DEGRADED_TEXT_LIMIT = 2_000;
const DEGRADE_SLACK_CHARS = 64;
const MIN_CLIP_CHARS = 40;
const SUMMARY_REQUEST_SHARE = 0.9;
const IMAGE_TOKENS = 4_784;
const PREPARED_COMPACTION_CARRY_BYTES = 256 * 1024;

export const CHECKPOINT_MARKER = "Summary of our conversation so far:";
export const RESUMPTION_MESSAGE = "Continue.";

const SYSTEM_PROMPT = `You are performing a CONTEXT CHECKPOINT COMPACTION. Create a handoff summary for another LLM that will resume the task.

Include:

- Current progress and key decisions made
- Important context, constraints, or user preferences
- What remains to be done, with clear next steps
- Any critical data, examples, or references needed to continue

Be concise, structured, and focused on helping the next LLM seamlessly continue the work. Write in the same language as the conversation. Do not continue the conversation, answer its questions, or invent facts. Only output the handoff summary.`;

const CHECKPOINT_PROMPT = `Update the previous checkpoint with the newer information in the conversation. If there is no previous checkpoint, create one from the conversation.

Make completed work explicit so the next model does not repeat it. Keep completed work separate from current and remaining work, and do not describe completed work as pending unless later messages show it must be redone. Preserve exact file paths, function names, commands, error messages, identifiers, and measured values when they are needed to continue.

Large tool outputs are the main thing to compress: reduce each to the findings the next model needs — what was searched or read, what it established, and the exact identifiers involved — rather than reproducing the output. The next model cannot see the originals, so nothing it would need to act on may be lost.`;

export const HANDOFF_REQUEST = `${SYSTEM_PROMPT}\n\n${CHECKPOINT_PROMPT}`;

const CAPPED_RESULT_PREFIX =
  "[Truncated by teve: tool result reduced during context compaction. Re-run the tool if you need the full output.]\n\n";
const NO_SUMMARY = "(The summary did not fit in the context window.)";
const OMITTED_FILE_NOTE =
  "[teve: a file in this message was omitted during context compaction: it is too large for the context window.]";

export const COMPACTION_STRATEGIES = ["auto", "native", "text"] as const;
export type CompactionStrategy = (typeof COMPACTION_STRATEGIES)[number];

export interface CompactionSettings {
  threshold: number;
  afterTurnThreshold?: number;
  backgroundThreshold?: number;
  model?: string;
  maxOutputTokens?: number;
  reasoning?: ModelReasoning;
  contextWindow?: number;
  summaryContextWindow?: number;
  strategy?: CompactionStrategy;
}

export type CompactionStage = "native" | "tail" | "text-tail" | "summary-only";

export interface CompactionState {
  inputTokens?: number;
  promptMessages?: number;
  estimateRatio?: number;
  lastStage?: CompactionStage;
}

export interface CompactionLimits {
  threshold: number;
  target: number;
  summary: number;
  background?: number;
}

export function compactionLimits(settings: CompactionSettings): CompactionLimits {
  const window = settings.contextWindow;
  const threshold =
    window === undefined ? UNKNOWN_WINDOW_THRESHOLD : Math.max(1, Math.floor(window * settings.threshold));
  const summaryWindow = settings.summaryContextWindow;
  return {
    threshold,
    target: Math.min(threshold, Math.floor((window ?? UNKNOWN_WINDOW_THRESHOLD) * TARGET_SHARE)),
    summary: summaryWindow ?? window ?? UNKNOWN_WINDOW_THRESHOLD,
    ...(settings.backgroundThreshold !== undefined && {
      background: Math.floor((threshold * settings.backgroundThreshold) / settings.threshold),
    }),
  };
}

const ratioOf = (state: CompactionState) => state.estimateRatio ?? DEFAULT_ESTIMATE_RATIO;

const DENSE_TEXT_CHUNK_CHARS = 65_536;

function denseTextTokens(
  text: string,
  minBonus: number,
  includeSinglePunctuation: boolean,
): number {
  const spans =
    /[A-Za-z0-9+/_=-]{20,}|(?=[A-Za-z0-9]*[A-Za-z])(?=[A-Za-z0-9]*[0-9])[A-Za-z0-9]{8,}|\d+|[{}[\],":]+|\\[nrt]|[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}]+/gu;
  let bonus = 0;
  for (let offset = 0; offset < text.length;) {
    let end = Math.min(text.length, offset + DENSE_TEXT_CHUNK_CHARS);
    if (
      end < text.length &&
      text.charCodeAt(end - 1) >= 0xd800 &&
      text.charCodeAt(end - 1) <= 0xdbff
    ) {
      end += 1;
    }
    const chunk = offset === 0 && end === text.length ? text : text.slice(offset, end);
    for (const [span] of chunk.matchAll(spans)) {
      const bytes = utf8Length(span);
      let tokens: number;
      if (/^\d+$/.test(span)) tokens = Math.ceil(span.length / 3);
      else if (span.length >= 8 && /[0-9]/.test(span) && /[A-Za-z]/.test(span)) {
        tokens = span.length / 1.35;
      } else if (/^[{}[\],":\\]/.test(span)) {
        if (!includeSinglePunctuation && (span.length === 1 || span.startsWith("\\"))) continue;
        tokens = Math.ceil(span.length / 2);
      } else if (bytes !== span.length) tokens = bytes / 2.7;
      else continue;
      bonus += Math.max(0, tokens - bytes / 4);
    }
    offset = end;
  }
  return bonus >= minBonus ? bonus : 0;
}

function omitProviderOptions(
  record: Readonly<Record<string, unknown>>,
): Readonly<Record<string, unknown>> {
  if (!Object.hasOwn(record, "providerOptions")) return record;
  const { providerOptions: _ignored, ...rest } = record;
  return rest;
}

function stripToolResultOutputProviderOptions(
  output: Readonly<Record<string, unknown>>,
): Readonly<Record<string, unknown>> {
  let next = omitProviderOptions(output);
  if (next.type === "content" && Array.isArray(next.value)) {
    const items = next.value as readonly unknown[];
    const nextValue = items.map(stripPartProviderOptions);
    if (nextValue.some((entry, index) => entry !== items[index])) {
      next = { ...next, value: nextValue };
    }
  }
  return next;
}

function stripPartProviderOptions(part: unknown): unknown {
  if (!isObject(part)) return part;
  let next: Readonly<Record<string, unknown>> = omitProviderOptions(part);
  if (next.type === "provider-opaque" && isObject(next.payload)) {
    const cleanedPayload = stripPartProviderOptions(next.payload);
    if (cleanedPayload !== next.payload) {
      next = { ...next, payload: cleanedPayload };
    }
  }
  if (next.type === "tool-result" && isObject(next.output)) {
    const cleanedOutput = stripToolResultOutputProviderOptions(next.output);
    if (cleanedOutput !== next.output) {
      next = { ...next, output: cleanedOutput };
    }
  }
  return next;
}

function stripMessageProviderOptions(value: unknown): unknown {
  if (!isObject(value)) return value;
  const cleaned = stripPartProviderOptions(value) as Readonly<Record<string, unknown>>;
  const { content } = cleaned;
  if (typeof cleaned.role === "string" && Array.isArray(content)) {
    const nextContent = content.map(stripPartProviderOptions);
    if (nextContent.some((part, index) => part !== content[index])) {
      return { ...cleaned, content: nextContent };
    }
  }
  return cleaned;
}

const usesEveTokenEstimates = () =>
  !inWorkflowContext() || patched("eve-media-token-estimates");

export function estimateTokens(value: unknown, scale = 1): number {
  return estimate(value, scale, usesEveTokenEstimates());
}

function estimate(value: unknown, scale: number, eve: boolean): number {
  const calibration = eve ? Math.max(1, scale) : scale;
  let mediaTokens = 0;
  const serialize = (item: unknown) => JSON.stringify(item, (_key, part: unknown) => {
    if (!isObject(part)) return part;
    if (eve) {
      const tokens = estimateFilePartTokens(part);
      if (tokens === undefined) return part;
      mediaTokens += tokens;
    } else {
      if ((part.type !== "file" && part.type !== "image" && part.type !== "media") ||
          typeof part.mediaType !== "string") return part;
      if (part.mediaType.startsWith("image/")) mediaTokens += IMAGE_TOKENS;
    }
    return { mediaType: part.mediaType, type: part.type };
  }) ?? "";
  let changed = false;
  let bonus = 0;
  const measure = (message: unknown) => {
    const cleaned = stripMessageProviderOptions(message);
    if (cleaned !== message) changed = true;
    const before = mediaTokens;
    const serialized = serialize(cleaned);
    const size = utf8Length(serialized);
    if (serialized.length >= 1024 && isObject(message) && (message.role === "tool" || message.role === "user")) {
      const tool = message.role === "tool";
      if (!eve || (tool ? Array.isArray(message.content) : typeof message.content === "string" || Array.isArray(message.content))) {
        const uplift = denseTextTokens(serialized, tool ? 32 : 64, tool);
        bonus += Math.max(0, uplift - (size / 4 + mediaTokens - before) * Math.max(0, calibration - 1));
      }
    }
    return size;
  };
  const measureArray = (items: readonly unknown[]) => {
    let size = 2 + Math.max(0, items.length - 1);
    for (const item of items) size += measure(item) || 4;
    return size;
  };
  let bytes: number;
  if (Array.isArray(value) && (!eve || !("toJSON" in value))) {
    bytes = eve ? measureArray(value) : value.reduce((sum: number, item: unknown) => sum + measure(item), 2 + Math.max(0, value.length - 1));
  } else if (eve && isPlainRecord(value) && !("toJSON" in value) &&
      typeof value.role !== "string" && (value.type !== "file" && value.type !== "image" && value.type !== "media")) {
    bytes = 0;
    const shell: Record<string, unknown> = Object.create(null);
    for (const [key, item] of Object.entries(value)) {
      if (Array.isArray(item) && !("toJSON" in item)) {
        shell[key] = [];
        bytes += measureArray(item) - 2;
      } else {
        shell[key] = item;
      }
    }
    bytes += measure(shell);
  } else {
    bytes = measure(value);
  }
  if (!eve && (changed || bonus > 0) && inWorkflowContext() && !patched("measure-visible-message-tokens")) {
    mediaTokens = 0;
    bytes = utf8Length(serialize(value));
    bonus = 0;
  }
  return (Math.ceil(bytes / 4) + mediaTokens) * calibration + Math.ceil(bonus);
}

const PROMPT_OVERHEAD_TOKENS = estimate([
  { role: "system", content: SYSTEM_PROMPT },
  { role: "user", content: formatPrompt({ previousCheckpoint: "", transcript: "" }) },
], 1, true);

export function inputTokenCount(messages: readonly ModelMessage[], state: CompactionState, overhead = 0): number {
  const { inputTokens, promptMessages } = state;
  const eve = usesEveTokenEstimates();
  const scale = eve ? estimateScale(state) : ratioOf(state);
  if (inputTokens === undefined || promptMessages === undefined || promptMessages > messages.length ||
      (eve && (!Number.isInteger(promptMessages) || promptMessages < 0))) {
    return Math.ceil(estimate(messages, scale, eve) + overhead * scale);
  }
  const appended = messages.slice(promptMessages);
  return inputTokens + (appended.length === 0 ? 0 : Math.ceil(estimate(appended, scale, eve)));
}

export function overflowLimits(
  messages: readonly ModelMessage[],
  state: CompactionState,
  limits: CompactionLimits,
  overhead: number
): CompactionLimits {
  const history = conversationTokens(messages, state);
  return {
    ...limits,
    target: Math.min(limits.target, Math.ceil(history / 2 + overhead * ratioOf(state))),
    summary: Math.min(limits.summary, Math.ceil(history * 0.75 + PROMPT_OVERHEAD_TOKENS * ratioOf(state))),
  };
}

export function shouldCompact(
  messages: readonly ModelMessage[],
  state: CompactionState,
  limits: CompactionLimits,
  overhead = 0
): boolean {
  return messages.length > 0 && inputTokenCount(messages, state, overhead) + PROMPT_OVERHEAD_TOKENS > limits.threshold;
}

export function withMeasurement(
  state: CompactionState,
  call: {
    inputTokens: number | undefined;
    prompt: readonly ModelMessage[];
    overhead?: number;
  }
): CompactionState {
  if (call.inputTokens === undefined || call.inputTokens <= 0) return state;
  const estimated = estimateTokens(call.prompt) + (call.overhead ?? 0);
  return {
    ...(state.lastStage !== undefined && state.inputTokens === undefined && { lastStage: state.lastStage }),
    estimateRatio: estimated > 0 ? call.inputTokens / estimated : state.estimateRatio,
    inputTokens: call.inputTokens,
    promptMessages: call.prompt.length,
  };
}

/** The state after a compaction: the prompt changed, so the provider's count no longer applies. */
export function afterCompaction(state: CompactionState, stage: CompactionStage): CompactionState {
  return { ...(state.estimateRatio !== undefined && { estimateRatio: state.estimateRatio }), lastStage: stage };
}

function estimateScale({ estimateRatio }: CompactionState): number {
  return estimateRatio !== undefined && Number.isFinite(estimateRatio) && estimateRatio > 1
    ? Math.min(DEFAULT_ESTIMATE_RATIO, estimateRatio)
    : 1;
}

export function conversationTokens(messages: readonly ModelMessage[], state: CompactionState, overhead = 0): number {
  if (!usesEveTokenEstimates()) return Math.ceil((estimate(messages, 1, false) + overhead) * ratioOf(state));
  const scale = estimateScale(state);
  return Math.ceil(estimate(messages, scale, true) + overhead * scale);
}

export function startsWithMessages(messages: readonly ModelMessage[], prefix: readonly ModelMessage[]): boolean {
  return (
    prefix.length <= messages.length &&
    prefix.every((message, index) => {
      const other = messages[index];
      return message === other || JSON.stringify(message) === JSON.stringify(other);
    })
  );
}

export interface PreparedCompaction {
  prefix: ModelMessage[];
  profile: string;
  outcome?: { messages: ModelMessage[]; stage: CompactionStage } | "failed";
}

export function carriedCompaction(prepared: PreparedCompaction | undefined, messages: readonly ModelMessage[]) {
  const outcome = prepared?.outcome;
  if (prepared === undefined || outcome === undefined || outcome === "failed") return undefined;
  if (utf8Length(JSON.stringify(outcome)) > PREPARED_COMPACTION_CARRY_BYTES) return undefined;
  if (!startsWithMessages(messages, prepared.prefix)) return undefined;
  return { ...outcome, profile: prepared.profile, covers: prepared.prefix.length };
}

type SummaryResponse = { text: string; finishReason: string };
export type Summarize = (prompt: { system: string; prompt: string }) => Promise<string | SummaryResponse>;

function completedSummary(response: string | SummaryResponse): string {
  const { text, finishReason } = typeof response === "string" ? { text: response, finishReason: "stop" } : response;
  if (finishReason === "content-filter") throw new Error("The compaction model filtered the summary.");
  if (typeof text !== "string" || !text.trim()) {
    throw new Error(`The compaction model returned an empty summary (finish reason: ${finishReason}).`);
  }
  if (finishReason !== "stop" && finishReason !== "other") {
    const advice = finishReason === "length" ? " Raise compaction.maxOutputTokens or use a model with a larger output limit." : "";
    throw new Error(`The compaction model returned an incomplete summary (finish reason: ${finishReason}).${advice}`);
  }
  return text;
}

export class CompactionOverLimitError extends Error {
  override name = "CompactionOverLimitError";
}

const overLimit = (room: number) =>
  new CompactionOverLimitError(
    `The agent's instructions and tools leave only ~${Math.max(0, room)} tokens for the conversation, too few to compact it. Shorten the instructions, remove tools, or raise \`compaction.threshold\`.`
  );

type Part = Exclude<ModelMessage["content"], string>[number];

const user = (content: string): ModelMessage => ({ role: "user", content });
const isFramework = (message: ModelMessage) =>
  message.role === "user" && (message.content === CHECKPOINT_MARKER || message.content === RESUMPTION_MESSAGE);

function latestToolStepTokens(messages: readonly ModelMessage[]): number {
  let start = messages.length;
  while (messages[start - 1]?.role === "tool") start -= 1;
  if (start === messages.length) return 0;
  if (messages[start - 1]?.role === "assistant") start -= 1;
  return estimateTokens(messages.slice(start));
}

function clipSummary(summary: string, fits: (text: string) => boolean): string | undefined {
  const render = (chars: number) => chars < MIN_CLIP_CHARS ? sliceUtf16Safe(summary, chars) : clipMiddle(summary, chars);
  if (!fits("")) return undefined;
  let low = 0;
  let high = summary.length;
  while (low < high) {
    const mid = Math.ceil((low + high) / 2);
    if (fits(render(mid))) low = mid;
    else high = mid - 1;
  }
  return render(low);
}

export async function compactMessages(
  messages: readonly ModelMessage[],
  state: CompactionState,
  limits: CompactionLimits,
  summarize: Summarize,
  overhead = 0,
  options?: { idle?: boolean; legacy?: boolean; turnStart?: ModelMessage; overflow?: boolean }
): Promise<{ messages: ModelMessage[]; stage: CompactionStage }> {
  const idle = options?.idle === true;
  const legacy = options?.legacy === true;
  const { conversation, previousCheckpoint } = extractPreviousCheckpoint(messages);
  // The limits are in tokens as the provider counts them. The messages are measured by estimate,
  // so each limit becomes an estimate, and the instructions and the tools come off it.
  const ratio = ratioOf(state);
  const available = Math.floor(limits.threshold / ratio) - overhead;
  const targetRoom = Math.floor(limits.target / ratio) - overhead;
  if (available <= 0) throw overLimit(available);
  const budget = Math.min(KEPT_TAIL_TOKENS, Math.floor(available / 2));

  // The message that the model answers. A compaction that drops it from the kept messages puts it back.
  const currentIndex = idle ? -1 : conversation.findLastIndex((message) => message.role === "user" && !isFramework(message));
  const current = conversation[currentIndex];
  const progressed = !legacy && current !== undefined && conversation.slice(currentIndex + 1).some(
    (message) => message.role === "assistant" || message.role === "tool"
  );
  const finalize = (candidate: ModelMessage[], request: ModelMessage | undefined, limit: number): ModelMessage[] => {
    if (idle) return candidate;
    if (!progressed || current === undefined) return resumeAfter(candidate, request, limit);
    if (candidate.at(-1) === current) return [...candidate, user(RESUMPTION_MESSAGE)];
    if (request !== undefined && candidate.at(-1)?.role === "tool" && !candidate.includes(current)) {
      return [...candidate.slice(0, 2), request, ...candidate.slice(2)];
    }
    return resumeAfter(candidate, undefined, limit);
  };

  const noFiles = current === undefined ? undefined : omitFiles(current);
  const floorCut = noFiles === undefined ? undefined : fitCurrentMessage(noFiles, 1)?.replay;
  const floorRequest =
    noFiles !== undefined && floorCut !== undefined && estimateTokens([floorCut]) < estimateTokens([noFiles])
      ? floorCut
      : noFiles;
  const floor = finalize(checkpointHead(""), floorRequest, Number.POSITIVE_INFINITY);
  const floorTokens = estimateTokens(floor);
  if (floorTokens > available) throw overLimit(available);
  const triggerRoom = Math.floor((limits.threshold - PROMPT_OVERHEAD_TOKENS) / ratio) - overhead;
  const threshold = !legacy && triggerRoom >= floorTokens ? triggerRoom : available;
  const step = legacy || idle ? 0 : latestToolStepTokens(conversation);
  const reserve = floorTokens + step <= threshold ? Math.min(step, Math.max(0, threshold - targetRoom)) : 0;
  const progressLimit = !legacy && previousCheckpoint !== undefined ? estimateTokens(messages) - 1 : threshold;
  const room = Math.min(threshold - reserve, Math.max(floorTokens, progressLimit));
  const within = (candidate: readonly ModelMessage[]) => estimateTokens(candidate) <= room;
  const reachesTarget = (candidate: readonly ModelMessage[]) => estimateTokens(candidate) <= Math.min(room, targetRoom);
  const checkpointCap = Math.floor(threshold / 2);
  const summarizeMessages = async (transcript: readonly ModelMessage[]) => {
    const response = await summarize(createCompactionPrompt({
      messages: transcript,
      previousCheckpoint,
      transcriptBudgetTokens: Math.max(1, Math.floor((limits.summary / ratio) * SUMMARY_REQUEST_SHARE)),
    }));
    return legacy && typeof response === "string" ? response : completedSummary(response);
  };
  const capSummary = (text: string) => {
    if (legacy) return text;
    const fits = (candidate: string) => estimateTokens(checkpointHead(candidate)) <= checkpointCap;
    return fits(text) ? text : clipSummary(text, fits) ?? "";
  };

  if (!legacy && !idle && (state.lastStage === undefined || options?.overflow) && current !== undefined) {
    const anchor = options?.turnStart === undefined ? -1 : conversation.lastIndexOf(options.turnStart, currentIndex);
    const start = anchor < 0 ? currentIndex : anchor;
    const turn = conversation.slice(start);
    const earlier = conversation.slice(0, start);
    const hasEarlier = earlier.some((message) => !isFramework(message));
    const build = (text: string) => resumeAfter([...checkpointHead(text), ...turn], undefined, room);
    if (
      (hasEarlier || (options?.overflow && turn.some(({ role }) => role === "tool"))) &&
      (turn.length > 1 || estimateTokens(turn) > budget) &&
      within(build(""))
    ) {
      const summary = capSummary(await summarizeMessages(capToolResults(hasEarlier ? earlier : turn)));
      const kept = build(summary);
      return { messages: within(kept) ? kept : build(clipSummary(summary, (text) => within(build(text))) ?? ""), stage: "tail" };
    }
  }

  const capped = capToolResults(conversation);
  const fit = current === undefined ? undefined : fitCurrentMessage(current, budget);
  const replay = fit?.replay ?? current;
  let keep = selectRecentWindowSize(capped, budget);
  if (replay !== undefined && currentIndex < capped.length - keep) {
    keep = selectRecentWindowSize(capped, Math.max(0, budget - estimateTokens([replay])));
  }
  const { recent } = splitForCompaction(capped, keep, idle);
  const fullSummary = await summarizeMessages(
    fit === undefined || progressed ? capped : capped.map((message, index) => (index === currentIndex ? fit.cut : message))
  );

  // A compaction that follows one that was not enough starts with the next smaller option.
  const start: CompactionStage =
    state.lastStage === undefined || state.lastStage === "native" ? "tail" : state.lastStage === "tail" ? "text-tail" : "summary-only";

  const summary = capSummary(fullSummary);
  if (start === "tail") {
    const build = (text: string) => finalize([...checkpointHead(text), ...withoutReasoning(recent)], replay, room);
    const verbatim = build(fullSummary);
    if (reachesTarget(verbatim)) return { messages: fullSummary === summary ? verbatim : build(summary), stage: "tail" };
  }
  if (start !== "summary-only") {
    const build = (text: string) => finalize([...checkpointHead(text), ...withoutToolMessages(recent)], replay, room);
    const stripped = build(fullSummary);
    if (reachesTarget(stripped)) return { messages: fullSummary === summary ? stripped : build(summary), stage: "text-tail" };
  }
  const noTail = finalize(checkpointHead(summary), replay, room);
  if (within(noTail)) return { messages: noTail, stage: "summary-only" };

  const withClippedSummary = (request: ModelMessage | undefined): ModelMessage[] | undefined => {
    const build = (text: string) => finalize(checkpointHead(text), request, room);
    const clipped = clipSummary(summary, (text) => within(build(text)));
    return clipped === undefined ? undefined : build(clipped);
  };
  const clipped = withClippedSummary(replay);
  if (clipped !== undefined) return { messages: clipped, stage: "summary-only" };

  const requestBudget = room - estimateTokens(finalize(checkpointHead(""), undefined, room));
  const request = noFiles === undefined ? undefined : (fitCurrentMessage(noFiles, requestBudget)?.replay ?? noFiles);
  return {
    messages: withClippedSummary(request) ?? withClippedSummary(floorRequest) ?? floor,
    stage: "summary-only",
  };
}

const checkpointHead = (summary: string): ModelMessage[] => [
  user(CHECKPOINT_MARKER),
  { role: "assistant", content: summary === "" ? NO_SUMMARY : summary },
];

function extractPreviousCheckpoint(messages: readonly ModelMessage[]): {
  conversation: ModelMessage[];
  previousCheckpoint: string | undefined;
} {
  const [marker, checkpoint] = messages;
  if (marker?.role !== "user" || marker.content !== CHECKPOINT_MARKER || checkpoint?.role !== "assistant") {
    return { conversation: [...messages], previousCheckpoint: undefined };
  }
  return { conversation: messages.slice(2), previousCheckpoint: assistantText(checkpoint) };
}

function resumeAfter(messages: ModelMessage[], replay: ModelMessage | undefined, threshold: number): ModelMessage[] {
  const lastRole = messages.at(-1)?.role;
  const alreadyKept =
    replay !== undefined && messages.some((message) => message.role === "user" && message.content === replay.content);
  if (lastRole !== undefined && lastRole !== "assistant") {
    const fits = replay !== undefined && !alreadyKept && estimateTokens([replay]) <= threshold;
    return lastRole === "tool" && fits ? [...messages, replay] : messages;
  }
  return [...messages, replay !== undefined && !alreadyKept ? replay : user(RESUMPTION_MESSAGE)];
}

function selectRecentWindowSize(messages: readonly ModelMessage[], budget: number): number {
  const maxKeep = Math.min(RECENT_WINDOW_SIZE, Math.max(messages.length - 1, 0));
  let keep = 0;
  let tokens = 0;
  for (let index = messages.length - 1; index >= 0 && keep < maxKeep; index -= 1) {
    const size = estimateTokens([messages[index]]);
    if (tokens + size > budget) break;
    tokens += size;
    keep += 1;
  }
  return keep;
}

/** Splits off the last `keep` messages. The kept part never starts with the result of a call that was cut off. */
function splitForCompaction(
  messages: readonly ModelMessage[],
  keep: number,
  idle = false
): { older: ModelMessage[]; recent: ModelMessage[] } {
  if (keep <= 0) return { older: [...messages], recent: [] };
  let split = messages.length - keep;
  while (
    split < messages.length &&
    (opensWithEarlierResult(messages[split] as ModelMessage) ||
      (idle && (messages[split] as ModelMessage).role === "assistant"))
  ) {
    split += 1;
  }
  return { older: messages.slice(0, split), recent: messages.slice(split) };
}

function opensWithEarlierResult(message: ModelMessage): boolean {
  if (message.role === "tool") return true;
  if (message.role !== "assistant" || typeof message.content === "string") return false;
  const calls = new Set(message.content.flatMap((part) => (part.type === "tool-call" ? [part.toolCallId] : [])));
  return message.content.some((part) => part.type === "tool-result" && !calls.has(part.toolCallId));
}

function withoutReasoning(messages: readonly ModelMessage[]): ModelMessage[] {
  const result: ModelMessage[] = [];
  for (const message of messages) {
    if (message.role !== "assistant" || typeof message.content === "string") {
      result.push(message);
      continue;
    }
    if (!message.content.some((part) => part.type === "reasoning")) {
      result.push(message);
      continue;
    }
    const content = message.content.filter((part) => part.type !== "reasoning");
    if (content.length > 0) result.push({ ...message, content });
  }
  return result;
}

function withoutToolMessages(messages: readonly ModelMessage[]): ModelMessage[] {
  return messages.flatMap((message): ModelMessage[] => {
    if (message.role === "tool") return [];
    if (message.role !== "assistant") return [message];
    const text = assistantText(message);
    return text.length > 0 ? [{ role: "assistant", content: text }] : [];
  });
}

function assistantText(message: ModelMessage): string {
  if (typeof message.content === "string") return message.content.trim();
  return message.content
    .flatMap((part) => (part.type === "text" ? [part.text] : []))
    .join("")
    .trim();
}

function capToolResults(messages: readonly ModelMessage[]): ModelMessage[] {
  return messages.map((message) => {
    if (message.role !== "tool") return message;
    let changed = false;
    const content = message.content.map((part) => {
      if (part.type !== "tool-result") return part;
      const serialized = serializeToolOutput(part.output);
      if (serialized.length <= PAYLOAD_LIMIT) return part;
      changed = true;
      return {
        ...part,
        output: {
          type: part.output.type === "error-text" ? ("error-text" as const) : ("text" as const),
          value: `${CAPPED_RESULT_PREFIX}${clipMiddle(serialized, PAYLOAD_LIMIT - CAPPED_RESULT_PREFIX.length)}`,
        },
      };
    });
    return changed ? { ...message, content } : message;
  });
}

function serializeToolOutput(output: unknown): string {
  const candidate = output as { type?: unknown; value?: unknown } | null;
  if (
    candidate !== null &&
    typeof candidate === "object" &&
    (candidate.type === "text" || candidate.type === "error-text") &&
    typeof candidate.value === "string"
  ) {
    return candidate.value;
  }
  return JSON.stringify(output) ?? "";
}

function omitFiles(message: ModelMessage): ModelMessage {
  if (typeof message.content === "string") return message;
  const parts: Part[] = [];
  let noted = false;
  for (const part of message.content) {
    if (part.type === "text") parts.push(part);
    else if (!noted) {
      noted = true;
      parts.push({ type: "text", text: OMITTED_FILE_NOTE });
    }
  }
  return noted ? ({ ...message, content: parts } as ModelMessage) : message;
}

function messageText(message: ModelMessage): string | undefined {
  if (typeof message.content === "string") return message.content;
  const texts = message.content.flatMap((part) => (part.type === "text" ? [part.text] : []));
  return texts.length === 0 ? undefined : texts.join("");
}

function fitCurrentMessage(
  message: ModelMessage,
  budget: number
): { cut: ModelMessage; replay: ModelMessage } | undefined {
  const text = messageText(message);
  if (text === undefined || budget <= 0 || estimateTokens([message]) <= budget) return undefined;

  const note = (omitted: number) =>
    `\n\n[teve: ${omitted} characters from the middle of this message were cut during context compaction to fit the context window.]\n\n`;
  const split = (start: number, end: number) => splitMessageText(message, start, end, note(end - start));
  let keptChars = Math.floor(budget * 4);
  while (keptChars > 0) {
    keptChars = Math.min(keptChars, text.length);
    const lead = Math.floor(keptChars * 0.2);
    const start = sliceUtf16Safe(text, lead).length;
    let end = text.length - (keptChars - lead);
    const after = text.charCodeAt(end);
    if (after >= 0xdc00 && after <= 0xdfff) end += 1;
    if (start < end) {
      const fitted = split(start, end);
      if (estimateTokens([fitted.replay]) <= budget) return fitted;
    }
    keptChars = Math.floor(keptChars * 0.9) - 1;
  }
  return split(0, text.length);
}

function splitMessageText(
  message: ModelMessage,
  start: number,
  end: number,
  note: string
): { cut: ModelMessage; replay: ModelMessage } {
  if (typeof message.content === "string") {
    return {
      cut: { ...message, content: message.content.slice(start, end) } as ModelMessage,
      replay: {
        ...message,
        content: `${message.content.slice(0, start)}${note}${message.content.slice(end)}`,
      } as ModelMessage,
    };
  }
  let offset = 0;
  let noted = false;
  const cutParts: Part[] = [];
  const replay: Part[] = [];
  for (const part of message.content) {
    if (part.type !== "text") {
      cutParts.push(part);
      replay.push(part);
      continue;
    }
    const from = Math.max(0, Math.min(part.text.length, start - offset));
    const to = Math.max(from, Math.min(part.text.length, end - offset));
    offset += part.text.length;
    if (to > from) cutParts.push({ ...part, text: part.text.slice(from, to) });
    const cutHere = to > from && !noted;
    if (cutHere) noted = true;
    const text = `${part.text.slice(0, from)}${cutHere ? note : ""}${part.text.slice(to)}`;
    if (text.length > 0) replay.push({ ...part, text });
  }
  if (!noted) replay.push({ type: "text", text: note });
  return {
    cut: { ...message, content: cutParts } as ModelMessage,
    replay: { ...message, content: replay } as ModelMessage,
  };
}

export function createCompactionPrompt(input: {
  messages: readonly ModelMessage[];
  previousCheckpoint: string | undefined;
  transcriptBudgetTokens?: number;
}): { system: string; prompt: string } {
  const entries = input.messages.map((message) => ({ role: message.role, content: renderMessage(message) }));
  const previousCheckpoint = input.previousCheckpoint?.trim() ?? "(none)";
  let omitted = 0;
  const format = () =>
    formatPrompt({ previousCheckpoint, transcript: formatTranscript(entries.slice(omitted), omitted) });

  if (input.transcriptBudgetTokens !== undefined) {
    let excessTokens = estimateTokens(format()) - input.transcriptBudgetTokens;
    for (let index = 0; index < entries.length && excessTokens > 0; index += 1) {
      const entry = entries[index] as (typeof entries)[number];
      const limit = Math.max(
        DEGRADED_TEXT_LIMIT,
        entry.content.length - Math.ceil(excessTokens * 4) - DEGRADE_SLACK_CHARS
      );
      const degraded = renderMessage(input.messages[index] as ModelMessage, limit);
      if (degraded.length >= entry.content.length) continue;
      excessTokens -= (utf8Length(entry.content) - utf8Length(degraded)) / 4;
      entries[index] = { role: entry.role, content: degraded };
    }
    while (excessTokens > 0 && omitted < entries.length - 1) {
      excessTokens -= utf8Length(formatEntry(entries[omitted] as (typeof entries)[number])) / 4;
      omitted += 1;
    }
  }
  return { system: SYSTEM_PROMPT, prompt: format() };
}

function formatPrompt(input: { previousCheckpoint: string; transcript: string }): string {
  return `<previous-checkpoint>
${input.previousCheckpoint}
</previous-checkpoint>

<conversation>
Conversation transcript:
${input.transcript}
</conversation>

${CHECKPOINT_PROMPT}`;
}

const formatEntry = (entry: { role: string; content: string }) => `### ${entry.role}\n${entry.content.trim()}\n\n`;

function formatTranscript(entries: readonly { role: string; content: string }[], omitted = 0): string {
  const sections = entries.filter((entry) => entry.content.trim().length > 0).map((entry) => formatEntry(entry).trimEnd());
  if (omitted > 0) {
    sections.unshift(`(${omitted} earlier messages are left out here. The conversation is longer than this model can read.)`);
  }
  return sections.length === 0 ? "(empty)" : sections.join("\n\n");
}

function renderMessage(message: ModelMessage, textLimit?: number): string {
  if (typeof message.content === "string") return renderText(message.content, textLimit);
  const payloadLimit = textLimit === undefined ? PAYLOAD_LIMIT : COMPACT_PAYLOAD_LIMIT;
  return message.content
    .map((part): string => {
      switch (part.type) {
        case "text":
          return renderText(part.text, textLimit);
        case "file":
          return `Attached file ${part.filename ?? "attachment"} (${part.mediaType})`;
        case "tool-call": {
          const input = part.input === undefined ? "" : capPayload(JSON.stringify(part.input) ?? "", payloadLimit);
          return input ? `Called ${part.toolName} with ${input}` : `Called ${part.toolName}`;
        }
        case "tool-result": {
          const status = part.output.type === "error-text" || part.output.type === "error-json" ? "errored" : "returned";
          const shown = part.output.type === "content" && part.output.value.some((item) => toolMediaHandle(item) !== undefined)
            ? { ...part.output, value: part.output.value.map((item) =>
                item.type === "file" && toolMediaHandle(item) !== undefined
                  ? { type: "text" as const, text: artifactLabel(item) }
                  : item) }
            : part.output;
          const output = capPayload(serializeToolOutput(shown), payloadLimit);
          return output ? `Tool ${part.toolName} ${status} ${output}` : `Tool ${part.toolName} ${status}`;
        }
        default:
          return "";
      }
    })
    .filter((rendered) => rendered.length > 0)
    .join("\n")
    .trim();
}

const renderText = (value: string, limit?: number) => (limit === undefined ? value.trim() : capText(value, limit));

/** The first `limit` UTF-16 units of a string, never half of a surrogate pair. */
function sliceUtf16Safe(value: string, limit: number): string {
  if (limit <= 0) return "";
  if (value.length <= limit) return value;
  const last = value.charCodeAt(limit - 1);
  return value.slice(0, last >= 0xd800 && last <= 0xdbff ? limit - 1 : limit);
}

const elisionMarker = (omitted: number) => ` … [${omitted} chars omitted] … `;

function clipMiddle(value: string, limit: number): string {
  if (value.length <= limit) return value;
  const kept = limit - elisionMarker(value.length).length;
  const head = sliceUtf16Safe(value, Math.ceil(kept * 0.6));
  let tailStart = value.length - (kept - head.length);
  const first = value.charCodeAt(tailStart);
  if (first >= 0xdc00 && first <= 0xdfff) tailStart += 1;
  return `${head}${elisionMarker(tailStart - head.length)}${value.slice(tailStart)}`;
}

const capPayload = (value: string, limit: number) => clipMiddle(value.replace(/\s+/g, " ").trim(), limit);

function capText(value: string, limit: number): string {
  const normalized = value.replace(/\s+/g, " ").trim();
  return normalized.length <= limit ? normalized : `${sliceUtf16Safe(normalized, limit).trimEnd()}…`;
}
