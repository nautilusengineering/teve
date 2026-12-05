type RequestBody = Record<string, unknown>;
export declare function inOrderOf(given: unknown, sent: unknown): unknown;
export declare function withCallersOrder(body: RequestBody, given: unknown): RequestBody;
export {};
