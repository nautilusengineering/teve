export interface TaskRef {
    readonly sessionId: string;
    readonly deliveryId: string;
}
export declare function encodeTaskId(ref: TaskRef): string;
export declare function decodeTaskId(taskId: string): TaskRef | undefined;
export declare function deliveryIdForMessage(messageId: string): string;
export declare function messageIdOfDelivery(deliveryId: string): string | undefined;
export declare function messageIdempotencyKey(ownerKey: string, messageId: string): string;
export declare function encodePageToken(contextId: string, at: number, seq: number): string;
export declare function decodePageToken(token: string, contextId: string): {
    readonly at: number;
    readonly seq: number;
} | null;
