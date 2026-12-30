import type { ModelMessage } from "ai";
export interface ToolArtifact {
    kind: "media" | "result";
    handle: string;
    mediaType: string;
    size: number;
    filename?: string;
}
export interface ToolMediaPart {
    type: "file";
    data: {
        type: "reference";
        reference: {
            teve: string;
        };
        size?: number;
        width?: number;
        height?: number;
        pages?: number;
    };
    mediaType: string;
    filename?: string;
}
export declare function toolMediaHandle(part: {
    type: string;
    data?: unknown;
}): string | undefined;
export declare function toolMediaHandles(messages: ModelMessage[]): Set<string>;
export declare function retainToolMedia(before: ModelMessage[], after: ModelMessage[], newestLimit?: number): ModelMessage[];
export declare function artifactLabel(part: {
    mediaType: string;
    filename?: string;
}): string;
export declare const claudeImageMarker: (handle: string, mediaType: string) => string;
export declare function parseClaudeImageMarker(text: string): {
    handle: string;
    mediaType: string;
} | undefined;
export declare function claudeImageHandles(value: unknown): string[];
