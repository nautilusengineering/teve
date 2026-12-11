/** UTF-8 byte length of a string without requiring Node's `Buffer`. */
export declare function utf8Length(text: string): number;
/**
 * Largest prefix length in `[0, Math.min(text.length, maxLength)]` satisfying `fits(cutoff)`
 * without splitting a UTF-16 surrogate pair.
 */
export declare function fitStringPrefix(text: string, maxLength: number, fits: (cutoff: number) => boolean): number;
/** Unwraps nested `.cause` errors to return the deepest non-empty message. */
export declare function rootMessage(error: unknown): string;
/** Deterministic JSON serialization with code-unit sorted object keys (omits `undefined` entries). */
export declare function canonicalJson(value: unknown): string;
export declare function expectObjectRecord(value: unknown, message: string): Record<string, unknown>;
export declare function expectOnlyKnownKeys(record: Record<string, unknown>, knownKeys: readonly string[], message: string): void;
export declare const CLIENT_TOOL_CLAIM_HEX: RegExp;
/** Generates one 32-byte lowercase hex secret per client instance and interaction. */
export declare function createToolClaim(): string;
/** Validates that a client-tool payload carries exactly one of `output` or a non-empty string `error`. */
export declare function clientToolResultKind(value: {
    output?: unknown;
    error?: unknown;
}): "output" | "error" | undefined;
export declare const EPHEMERAL_CONTEXT_MAX_ITEMS = 32;
export declare const EPHEMERAL_CONTEXT_MAX_BYTES: number;
export declare function validateEphemeralContext(value: unknown): string | undefined;
