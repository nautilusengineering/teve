import type { StoredLine } from "./envelope.js";
import type { SessionView } from "../session-projection/tables.js";
/** A way a session stream broke the event contract: where it happened, which rule, and why. */
export interface Violation {
    /** The position of the line that broke the rule. */
    readonly position: number;
    /** The fact's index in its commit; absent for a progress record or the whole line. */
    readonly index?: number;
    readonly type?: string;
    readonly rule: ViolationRule;
    readonly message: string;
}
/** The contract rule a {@link Violation} broke. */
export type ViolationRule = "envelope" | "schema" | "introduce-before-reference" | "introduced-twice" | "one-terminal" | "closed-outcome" | "closure" | "after-session-end" | "one-open-turn" | "attempts" | "progress" | "paused-on-person" | "serves-running-task" | "batch-settles-together" | "cleared-before-start";
/** Checks a session stream line by line against the event contract, reporting each {@link Violation}. */
export interface StreamChecker {
    /** Checks the next line. Positions must increase; a repeated position is a duplicate, skipped. */
    check(line: StoredLine, position: number): readonly Violation[];
}
export declare function createStreamChecker(options?: {
    readonly validate?: (record: unknown, kind: "fact" | "progress") => string | undefined;
    readonly seed?: SessionView;
}): StreamChecker;
export declare function registerStreamContractChecker(): void;
