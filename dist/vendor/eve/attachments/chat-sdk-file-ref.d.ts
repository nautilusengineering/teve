import type { Attachment } from "chat";
export declare const CHAT_SDK_FILE_PROTOCOL = "chat-sdk-file:";
export interface ChatSdkFileRef {
    readonly adapter: string;
    readonly attachment: Pick<Attachment, "fetchMetadata" | "mimeType" | "name" | "size" | "type" | "url">;
}
export declare function encodeChatSdkFileRef(ref: ChatSdkFileRef): URL;
export declare function parseChatSdkFileRef(url: URL): ChatSdkFileRef | null;
