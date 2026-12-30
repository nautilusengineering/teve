export interface WorkspaceSandbox {
    resolvePath(path: string): string;
    run(input: {
        signal?: AbortSignal;
        command: string;
    }): PromiseLike<{
        exitCode: number;
        stderr: string;
        stdout: string;
    }>;
}
export declare const MAX_GREP_LIMIT = 200;
export declare const MAX_GREP_COMMAND_BYTES: number;
export declare const MAX_GREP_LINE_BYTES: number;
export declare const MAX_GREP_RETURN_BYTES: number;
export declare const GREP_OUTPUT_MODES: readonly ["files_with_matches", "content", "count"];
type GrepOutputMode = (typeof GREP_OUTPUT_MODES)[number];
interface GrepCommandInput {
    readonly contextLines: number;
    readonly glob: string | undefined;
    readonly ignoreCase: boolean;
    readonly limit: number;
    readonly literal: boolean;
    readonly outputMode: GrepOutputMode;
    readonly path: string;
    readonly pattern: string;
}
/**
 * Result of a `grep` search: the formatted matches, how many matched, the output mode and
 * path searched, and whether the output was truncated.
 */
export interface GrepSearchResult {
    readonly content: string;
    readonly matchCount: number;
    readonly outputMode: GrepOutputMode;
    readonly path: string;
    readonly truncated: boolean;
}
/**
 * Input to the `grep` tool: the pattern to search for and options that scope the search and
 * shape its output.
 */
export interface GrepToolInput {
    readonly context?: number;
    readonly glob?: string;
    readonly ignoreCase?: boolean;
    readonly limit?: number;
    readonly literal?: boolean;
    readonly outputMode?: GrepOutputMode;
    readonly path?: string;
    readonly pattern: string;
}
export declare function shouldUseFixedStrings(pattern: string, literal: boolean | undefined): boolean;
export declare function effectiveOutputMode(outputMode: GrepOutputMode | undefined): GrepOutputMode;
export declare function effectiveLimit(limit: number | undefined): number;
export declare function assertNoParentSegments(resolved: string, requested?: string): string;
export declare function executeGrepSearch(input: GrepToolInput, sandbox: WorkspaceSandbox, abortSignal?: AbortSignal): Promise<GrepSearchResult>;
export declare function buildSearchCommand(input: GrepCommandInput): string;
export declare function buildRipgrepCommand(input: GrepCommandInput): string;
export declare function buildPosixGrepCommand(input: GrepCommandInput): string;
export declare function processGrepOutput(input: {
    readonly commandTruncated?: boolean;
    readonly contextLines?: number;
    readonly limit: number;
    readonly outputMode: GrepOutputMode;
    readonly path: string;
    readonly stdout: string;
}): GrepSearchResult;
export {};
