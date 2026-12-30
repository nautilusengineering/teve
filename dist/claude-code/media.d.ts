import { type ToolMediaPart } from "../tool-media-ref.js";
import type { ArtifactTarget } from "../tools/media-result.js";
import type { ClaudeTranscriptLine } from "../types.js";
export declare const IMAGE: RegExp;
export type ClaudeToolContent = {
    type: "text";
    text: string;
} | {
    type: "image";
    data: string;
    mimeType: string;
};
export declare class ClaudeMedia {
    private readonly target;
    private readonly stored;
    private readonly loaded;
    constructor(target: ArtifactTarget | undefined);
    toolContent(parts: readonly ({
        type: "text";
        text: string;
    } | ToolMediaPart)[]): Promise<ClaudeToolContent[]>;
    dehydrate(line: ClaudeTranscriptLine): Promise<ClaudeTranscriptLine>;
    hydrate(line: ClaudeTranscriptLine): Promise<ClaudeTranscriptLine>;
    private store;
    private read;
}
