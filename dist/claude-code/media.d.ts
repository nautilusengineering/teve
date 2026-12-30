import type { ArtifactTarget } from "../tools/media-result.js";
import type { ClaudeToolOutcome, ClaudeTranscriptLine } from "../types.js";
export declare const IMAGE: RegExp;
export type ClaudeToolContent = {
    type: "text";
    text: string;
} | {
    type: "image";
    data: string;
    mimeType: string;
};
type ToolParts = NonNullable<ClaudeToolOutcome["content"]>;
export declare class ClaudeMedia {
    private readonly target;
    private readonly warn;
    private readonly stored;
    private readonly loaded;
    constructor(target: ArtifactTarget | undefined, warn?: (message: string, error: unknown) => void);
    release(parts: ToolParts | undefined): Promise<void>;
    toolContent(parts: ToolParts): Promise<ClaudeToolContent[]>;
    dehydrate(line: ClaudeTranscriptLine): Promise<ClaudeTranscriptLine>;
    hydrate(line: ClaudeTranscriptLine): Promise<ClaudeTranscriptLine>;
    private store;
    private read;
}
export {};
