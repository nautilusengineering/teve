import type { ErrorInfo } from "../../protocol/session-events/envelope.js";
import type { ContentCompletedData } from "../../protocol/session-events/families/content.js";
export declare function replyTextOf(part: ContentCompletedData): string | undefined;
export declare function errorHintOf(error: ErrorInfo | undefined): {
    readonly message?: string;
    readonly details?: {
        readonly name: string;
    };
};
export declare function failureNotice(ending: {
    readonly outcome: string;
    readonly error?: ErrorInfo;
}, scope: "turn" | {
    readonly restart: string;
}): string | undefined;
