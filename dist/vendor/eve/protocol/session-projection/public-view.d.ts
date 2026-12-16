import { type ReceivedEvent } from "./fold.js";
import { type CallState, type Interaction } from "./ui-selectors.js";
import type { Capability } from "../session-events/families/call.js";
import type { InteractionSubject } from "../session-events/families/interaction.js";
import type { ErrorInfo, JsonValue } from "../session-events/envelope.js";
import { type SessionView } from "./session-view.js";
import type { CallFilter, CallObservation, TurnObservation, DeliveryObservation, TaskObservation, RunObservation, ContentObservation, ChildObservation, SessionObservation, SessionUsage, CallPreviewObservation, ContentPreviewObservation, Activity, ObservationTiming, Waiting } from "./observations.js";
export type { SessionView } from "./session-view.js";
export type * from "./observations.js";
export type { ReceivedEvent } from "./fold.js";
export type { CallState } from "./ui-selectors.js";
export { showsActivity } from "./ui-selectors.js";
export type { RequestStatus } from "./request-status.js";
/** A new empty snapshot, without a mutable table representation. */
export declare function emptySessionView(): SessionView;
/** Returns a new snapshot; incomplete commits remain private until their last event arrives. */
export declare function foldEvents(view: SessionView, events: readonly ReceivedEvent[]): SessionView;
/** Durable position of the next line, not an event count. */
export declare function position(view: SessionView): number;
/** The session's lifecycle status, outcome, runtime identity, and parent. */
export declare function session(view: SessionView): SessionObservation;
/** One turn by id, or `undefined` when the view does not hold it. */
export declare function turn(view: SessionView, turnId: string): TurnObservation | undefined;
/** Retained turns, in the order they started. */
export declare function turns(view: SessionView): readonly TurnObservation[];
/**
 * The latest turn while it is still running, or `undefined` when none is or the session has ended.
 */
export declare function activeTurn(view: SessionView): TurnObservation | undefined;
/** Turns on the selected conversation branch, oldest first. */
export declare function conversation(view: SessionView): readonly TurnObservation[];
/** One call by id with its display state, label, owner, and committed input and output. */
export declare function call(view: SessionView, callId: string): CallObservation | undefined;
/** Calls matching a {@link CallFilter}, or every call when no filter is given. */
export declare function calls(view: SessionView, filter?: CallFilter): readonly CallObservation[];
/** Where a call stands, for a display; `undefined` when the view does not hold it. */
export declare function callState(view: SessionView, callId: string): CallState | undefined;
/** A projected call already carries its display label; request facts may also be labelled. */
export declare function callLabel(value: CallObservation | {
    readonly capability: Capability;
    readonly label?: string;
    readonly status?: "requested" | "running" | "settled";
}, preview?: {
    readonly label?: string;
}): string;
/**
 * The call that holds a call's output: the call itself, or the call it took its output from when
 * it completed with another call's output.
 */
export declare function callOutputSource(view: SessionView, callId: string): CallObservation | undefined;
/** One interaction, such as an approval or question, by id. */
export declare function interaction(view: SessionView, interactionId: string): Interaction | undefined;
/** Every interaction in the session, open or settled. */
export declare function interactions(view: SessionView): readonly Interaction[];
/**
 * Interactions still awaiting an answer, oldest first, optionally narrowed by request kind or by
 * the call, task, turn, or other subject they concern. Empty once the session has ended.
 */
export declare function openInteractions(view: SessionView, filter?: {
    readonly kind?: string;
    readonly about?: InteractionSubject;
}): readonly Interaction[];
/**
 * The open request a typed reply answers now: a budget prompt first, then the oldest request with
 * no answer waiting. A channel that can only show text shows this one alone, so a reply answers
 * the request the person sees.
 */
export declare function nextPrompt(view: SessionView): Interaction | undefined;
/** One delivered message by id. */
export declare function delivery(view: SessionView, deliveryId: string): DeliveryObservation | undefined;
/** Delivered messages, optionally only those consumed by one turn. */
export declare function deliveries(view: SessionView, filter?: {
    readonly turnId?: string;
}): readonly DeliveryObservation[];
/**
 * Admitted messages that no turn has consumed yet, oldest first. Empty once the session has ended.
 */
export declare function queue(view: SessionView): readonly DeliveryObservation[];
/** One background task by id. */
export declare function task(view: SessionView, taskId: string): TaskObservation | undefined;
/**
 * Background tasks, optionally by status: `working` while a call inside them runs, `idle` while
 * running with no call in flight, or `ended`.
 */
export declare function tasks(view: SessionView, filter?: {
    readonly status?: "working" | "idle" | "ended";
}): readonly TaskObservation[];
/** Model runs, optionally only those of one turn. */
export declare function runs(view: SessionView, filter?: {
    readonly turnId?: string;
}): readonly RunObservation[];
/** One committed content part by id. */
export declare function part(view: SessionView, partId: string): ContentObservation | undefined;
/** Committed content parts, optionally narrowed by model run, turn, or kind. */
export declare function parts(view: SessionView, filter?: {
    readonly runId?: string;
    readonly turnId?: string;
    readonly kind?: string;
}): readonly ContentObservation[];
/** The content parts that make up a turn's reply, in order. */
export declare function reply(view: SessionView, turnId: string): readonly ContentObservation[];
/** Child agent sessions linked to this session, with the call that started each when known. */
export declare function children(view: SessionView): readonly ChildObservation[];
/** Token usage accumulated across the session. */
export declare function usage(view: SessionView): SessionUsage;
/**
 * The error that failed the given turn, or else the session's failure; `undefined` when neither
 * failed.
 */
export declare function failure(view: SessionView, turnId?: string): ErrorInfo | undefined;
/**
 * Whether the session has nothing in progress: no turn working, queued message, running change,
 * or working task. A turn waiting only on an interaction counts as idle.
 */
export declare function idle(view: SessionView): boolean;
/**
 * What an unsettled turn is waiting on; `undefined` when the turn has settled or the session has
 * ended.
 */
export declare function waiting(view: SessionView, turnId: string): Waiting | undefined;
/** What the agent is doing now, for the active turn or the given one. */
export declare function activity(view: SessionView, filter?: {
    readonly turnId?: string;
}): Activity;
/** Uncommitted streaming input and progress for a call, while it is still being produced. */
export declare function callPreview(view: SessionView, callId: string): CallPreviewObservation | undefined;
/** Uncommitted text streaming into content parts, optionally only for one model run. */
export declare function contentPreviews(view: SessionView, filter?: {
    readonly runId?: string;
}): readonly ContentPreviewObservation[];
/** Map of custom data kinds to their JSON-serializable payload types. */
export type AppDataMap = Readonly<Record<string, JsonValue>>;
/** One durable custom data entry projected from `data.emitted`. */
export interface DataObservation<TKind extends string = string, TValue extends JsonValue = JsonValue> {
    readonly kind: TKind;
    readonly id?: string;
    readonly value: TValue;
    readonly turnId?: string;
    readonly taskId?: string;
    readonly runId?: string;
    readonly changeId?: string;
    readonly timing: ObservationTiming;
}
/** Filter for selecting durable custom data with {@link data}. */
export interface DataFilter<TKind extends string = string> {
    readonly kind?: TKind;
    readonly turnId?: string;
}
/** Durable custom data recorded on the session, optionally filtered by `kind` and/or `turnId`. */
export declare function data<TData extends AppDataMap = AppDataMap, TKind extends keyof TData & string = keyof TData & string>(view: SessionView, filter?: DataFilter<TKind>): readonly {
    [K in TKind]: DataObservation<K, TData[K]>;
}[TKind][];
/** Latest durable custom data value for `kind`, optionally filtered by `turnId` and/or `id`. */
export declare function latestData<TData extends AppDataMap = AppDataMap, TKind extends keyof TData & string = keyof TData & string>(view: SessionView, kind: TKind, filter?: {
    readonly turnId?: string;
    readonly id?: string;
}): TData[TKind] | undefined;
