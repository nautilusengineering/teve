export type SandboxLifecycleEvent = {
    readonly kind: "mutated";
    readonly sessionId: string;
    readonly paths?: readonly string[];
} | {
    readonly kind: "recreated";
    readonly sessionId: string;
} | {
    readonly kind: "stopped";
    readonly sessionId: string;
    readonly reason: "stopped" | "deleted" | "session-end";
};
export type SandboxLifecycleListener = (event: SandboxLifecycleEvent) => void;
export declare function onSandboxLifecycle(listener: SandboxLifecycleListener): () => void;
export declare function emitSandboxLifecycle(event: SandboxLifecycleEvent): void;
