export type JsonBoundsViolation = "complexity" | "prototype" | "size";
export declare function checkJsonBounds(value: unknown, limits?: {
    readonly maxBytes?: number;
    readonly maxDepth?: number;
    readonly maxNodes?: number;
}): JsonBoundsViolation | undefined;
