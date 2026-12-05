import { type BoatClient, type BoatCreateSandboxRequest, type BoatDesktopUrl, type BoatDesktopUrlOptions, type BoatLifecycleState, type BoatRequestOptions, type BoatResumeSandboxRequest, type BoatSandboxInfo } from "./client.js";
/**
 * External store mapping a persistent machine key (such as an agent ID or
 * operator ID) to its Boat sandbox ID.
 */
export interface BoatSandboxBindingStore {
    get(input: {
        readonly key: string;
        readonly signal?: AbortSignal;
    }): Promise<string | null> | string | null;
    /**
     * Atomically claims `sandboxId` for `key`.
     * Return `{ claimed: false, sandboxId: existingId }` if another caller beat
     * this one; BoatSandbox deletes its duplicate and attaches to `existingId`.
     */
    claim(input: {
        readonly key: string;
        readonly sandboxId: string;
        readonly signal?: AbortSignal;
    }): Promise<{
        readonly claimed: boolean;
        readonly sandboxId: string;
    }> | {
        readonly claimed: boolean;
        readonly sandboxId: string;
    };
    /** Removes the binding for `key` only if it still points to `sandboxId`. */
    release?(input: {
        readonly key: string;
        readonly sandboxId: string;
        readonly signal?: AbortSignal;
    }): Promise<void> | void;
}
export interface BoatMachineStateSnapshot {
    readonly state: BoatLifecycleState;
    readonly sandboxId: string | null;
    readonly sandbox: BoatSandboxInfo | null;
}
export interface BoatMachineLookupOptions extends BoatRequestOptions {
    readonly key: string;
    readonly namespace?: string;
    readonly binding?: BoatSandboxBindingStore;
    /**
     * Explicit labels identifying the machine on Boat (for example
     * `{ agent: agentId, source: "my-app" }`). When omitted, defaults to
     * `{ "teve.machine": <key>, ...(namespace && { "teve.namespace": namespace }) }`.
     */
    readonly matchLabels?: Readonly<Record<string, string>>;
}
export interface BoatMachineEnsureOptions extends BoatMachineLookupOptions {
    readonly create?: Omit<BoatCreateSandboxRequest, "labels"> & {
        readonly labels?: Readonly<Record<string, string>>;
    };
    readonly resume?: BoatResumeSandboxRequest;
    /**
     * Replaces the `Idempotency-Key` that is derived from the lookup labels.
     * Every worker must pass the same value for the same machine.
     */
    readonly idempotencyKey?: string;
    /**
     * Who in the Boat organization can use the machine. Default: `"private"`,
     * because the desktop holds signed-in sessions. A new machine is created
     * private, and an existing shared one is made private before use.
     */
    readonly visibility?: "private" | "shared";
    readonly readyTimeoutMs?: number;
    readonly pollMs?: number;
}
/** Builds a clean Boat-safe display name from a human label and stable key. */
export declare function boatSandboxName(label: string, key: string, prefix?: string): string;
/** Encodes a key so it always fits within Boat's 256-byte label value limit. */
export declare function encodeBoatLabelValue(value: string): string;
/** Builds the default Boat lookup labels for a persistent machine key. */
export declare function defaultMachineMatchLabels(key: string, namespace?: string): Record<string, string>;
/** Validates labels against Boat Public API v1 constraints before sending. */
export declare function validateBoatLabels(labels: Readonly<Record<string, string>>): Record<string, string>;
export declare function boatSandboxIsGone(sandbox: BoatSandboxInfo | null | undefined): boolean;
/**
 * Finds the Boat sandbox that carries every key/value in `labels`. With more
 * than one match it returns the oldest, whatever their states, so that every
 * caller picks the same one. A sandbox in `error` still counts: Boat can
 * resume it.
 */
export declare function findBoatSandboxByLabels(client: BoatClient, labels: Readonly<Record<string, string>>, options?: BoatRequestOptions): Promise<BoatSandboxInfo | null>;
/** The `Idempotency-Key` for the sandbox that `labels` identify. The same labels give the same key in every process. */
export declare function boatIdempotencyKey(labels: Readonly<Record<string, string>>): string;
/**
 * Creates or reuses the sandbox identified by these labels. Concurrent creates must share Boat's
 * idempotency key. Discover a competing create by labels and advance keys deterministically after
 * deletion.
 */
export declare function createBoatSandboxOnce(client: BoatClient, request: BoatCreateSandboxRequest & {
    readonly labels: Readonly<Record<string, string>>;
}, options: BoatRequestOptions & {
    readonly identityLabels: Readonly<Record<string, string>>;
    readonly idempotencyKey?: string;
}): Promise<BoatSandboxInfo>;
export declare function requirePrivateBoatSandbox(client: BoatClient, sandbox: BoatSandboxInfo, signal?: AbortSignal): Promise<void>;
export declare function getPersistentBoatMachineState(client: BoatClient, options: BoatMachineLookupOptions): Promise<BoatMachineStateSnapshot>;
/**
 * Resolves and atomically claims the persistent machine for this key. A recoverable sandbox retains its
 * binding. New machines are private unless explicitly shared.
 */
export declare function ensurePersistentBoatMachine(client: BoatClient, options: BoatMachineEnsureOptions, mapCreateError?: (error: unknown) => unknown): Promise<{
    readonly sandboxId: string;
    readonly sandbox: BoatSandboxInfo;
    readonly created: boolean;
}>;
/** Stops/archives the persistent machine while keeping its disk intact. */
export declare function sleepPersistentBoatMachine(client: BoatClient, options: BoatMachineLookupOptions): Promise<BoatMachineStateSnapshot>;
/** Wakes the persistent machine if needed and mints a fresh interactive desktop/VNC URL. */
export declare function openPersistentBoatDesktop(client: BoatClient, options: BoatMachineEnsureOptions & {
    readonly desktop?: BoatDesktopUrlOptions;
}): Promise<{
    readonly sandboxId: string;
} & BoatDesktopUrl>;
/**
 * Permanently deletes the machine, snapshots, and signed-in state. Authorize the machine owner before
 * calling.
 */
export declare function resetPersistentBoatMachine(client: BoatClient, options: BoatMachineLookupOptions): Promise<void>;
