import type { Fact, Progress } from "./facts.js";
/** The family a fact or progress record belongs to: the `family` part of its `family.verb` type. */
export type Family = "session" | "delivery" | "turn" | "model" | "content" | "call" | "task" | "interaction" | "response" | "child" | "context" | "data" | "usage";
/**
 * A fact's role in its family's lifecycle: it introduces an entity, updates an open one, ends it,
 * introduces and ends it at once (a content part), or records something with no lifecycle.
 */
export type FactRole = "introduces" | "updates" | "terminal" | "complete" | "record";
/** How a fact type fits the session lifecycle: its family, its role, and the field naming its entity. */
export interface FactDescriptor {
    readonly family: Family;
    readonly role: FactRole;
    /** The payload field that names the entity the fact is about. */
    readonly idField: string;
}
/** Every outcome a `session.ended` fact can carry, as a runtime list of {@link SessionOutcome} values. */
export declare const SESSION_OUTCOMES: readonly ["completed", "failed"];
/** Every outcome a `delivery.settled` fact can carry, as a runtime list of {@link DeliveryOutcome} values. */
export declare const DELIVERY_OUTCOMES: readonly ["handled", "awaiting-input", "applied", "ignored", "refused", "failed"];
/** Every outcome a `turn.settled` fact can carry, as a runtime list of {@link TurnOutcome} values. */
export declare const TURN_OUTCOMES: readonly ["completed", "failed", "cancelled"];
/** Every outcome a `model.settled` fact can carry, as a runtime list of {@link ModelOutcome} values. */
export declare const MODEL_OUTCOMES: readonly ["completed", "failed", "interrupted", "abandoned"];
/** Every outcome a `call.settled` fact can carry, as a runtime list of {@link CallOutcome} values. */
export declare const CALL_OUTCOMES: readonly ["completed", "failed", "rejected", "interrupted", "abandoned"];
/** Every outcome a `task.ended` fact can carry, as a runtime list of {@link TaskOutcome} values. */
export declare const TASK_OUTCOMES: readonly ["completed", "failed", "cancelled"];
/** Every outcome an `interaction.settled` fact can carry, as a runtime list of {@link InteractionOutcome} values. */
export declare const INTERACTION_OUTCOMES: readonly ["accepted", "declined", "invalid", "failed", "withdrawn", "interrupted", "abandoned", "expired"];
/** Every outcome a `response.settled` fact can carry, as a runtime list of {@link ResponseOutcome} values. */
export declare const RESPONSE_OUTCOMES: readonly ["applied", "refused", "failed", "withdrawn", "abandoned", "expired"];
/** Every outcome a `context.settled` fact can carry, as a runtime list of {@link ContextOutcome} values. */
export declare const CONTEXT_OUTCOMES: readonly ["completed", "failed", "cancelled", "interrupted"];
type TerminalType = Extract<Fact["type"], `${string}.${"ended" | "settled"}`>;
/** Each terminal's closed outcome set. A value outside it is a contract violation. */
export declare const TERMINAL_OUTCOMES: {
    readonly [TType in TerminalType]: readonly string[];
};
/** Every fact type the session stream records, mapped to its {@link FactDescriptor}. */
export declare const FACT_CATALOG: {
    readonly [TType in Fact["type"]]: FactDescriptor;
};
/** How a progress record type maps to its family and the field naming the entity it previews. */
export interface ProgressDescriptor {
    readonly family: Family;
    readonly idField: string;
}
export declare const PROGRESS_CATALOG: {
    readonly [TType in Progress["type"]]: ProgressDescriptor;
};
/** The `type` of any fact the session stream records, such as `turn.started`. */
export type FactType = Fact["type"];
/** The `type` of any progress record, such as `content.delta`. */
export type ProgressType = Progress["type"];
export declare function isFactType(type: unknown): type is FactType;
export declare function isProgressType(type: unknown): type is ProgressType;
export declare function isTerminalType(type: unknown): type is TerminalType;
export declare function isKnownOutcome(type: TerminalType, outcome: unknown): boolean;
export declare function contentPhase(phase: unknown): "narration" | "reply";
export {};
