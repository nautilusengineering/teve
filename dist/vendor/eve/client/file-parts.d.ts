import type { MessageContent, MessageFilePart, MessagePart } from "../shared/message-content.js";
export declare function createDataUrlFilePart(input: {
    readonly bytes: Uint8Array;
    readonly filename?: string;
    readonly mediaType: string;
}): MessageFilePart;
export declare function createTextWithFileContent(input: {
    readonly bytes: Uint8Array;
    readonly filename?: string;
    readonly mediaType: string;
    readonly text: string;
}): MessagePart[];
export declare function messageForRequest(message: MessageContent): MessageContent;
