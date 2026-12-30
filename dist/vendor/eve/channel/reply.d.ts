import type { ErrorInfo } from "../protocol/session-events/envelope.js";
import type { ContentCompletedData } from "../protocol/session-events/families/content.js";
export declare function replyTextOf(part: ContentCompletedData): string | undefined;
export declare function errorHintOf(error: ErrorInfo | undefined): {
    readonly message?: string;
    readonly details?: {
        readonly name: string;
    };
};
export interface FailureNoticeOptions {
    readonly formatFixable?: (input: {
        readonly error: ErrorInfo;
        readonly hint: string;
        readonly introduction: string;
        readonly followUp?: string;
    }) => string;
    readonly formatErrorId?: (errorId: string) => string;
}
export declare function failureNotice(ending: {
    readonly outcome: string;
    readonly error?: ErrorInfo;
}, scope: "turn" | {
    readonly restart: string;
    readonly followUp?: string;
}, options?: FailureNoticeOptions): string | undefined;
