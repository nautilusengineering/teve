export type JsonBodyRead = {
    readonly kind: "json";
    readonly value: unknown;
} | {
    readonly kind: "empty";
} | {
    readonly kind: "too-large";
} | {
    readonly kind: "invalid-json";
};
export declare function readJsonBody(request: Pick<Request, "body" | "headers">, maxBytes: number): Promise<JsonBodyRead>;
