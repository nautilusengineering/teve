export declare const BOAT_DEFAULT_BASE_URL = "https://boat.dev/api/v1";
/** Default Boat auto-archive idle TTL (1 hour). Boat snapshots disk on archive. */
export declare const BOAT_DEFAULT_TTL_SECONDS = 3600;
/** Direct `/files` read/write limit enforced by Boat Public API v1 (5 MiB). */
export declare const BOAT_DIRECT_FILE_MAX_BYTES: number;
/** Most output `execCommand` keeps per stream. Boat keeps 8 MiB per stream for a waiting command. */
export declare const BOAT_COMMAND_MAX_OUTPUT_BYTES: number;
/** Default upper bound when downloading binary artifacts such as screenshots. */
export declare const BOAT_DEFAULT_MAX_ARTIFACT_BYTES: number;
export type BoatMachineType = "small" | "default" | "large" | "xlarge";
/**
 * `error` is a failed start or a machine Boat lost contact with. Its disk and
 * snapshots remain, and a resume brings it back. `uncreated` is a sandbox that
 * no longer exists.
 */
export type BoatLifecycleState = "starting" | "running" | "stopping" | "stopped" | "error" | "uncreated";
export interface BoatClientConfig {
    readonly apiKey?: string;
    readonly baseUrl?: string;
    readonly org?: string;
    readonly fetch?: typeof fetch;
}
export interface BoatRequestOptions {
    readonly signal?: AbortSignal;
    readonly timeoutMs?: number;
}
export interface BoatSandboxNetworkInfo {
    readonly mode: "open" | "deny" | "allow";
    readonly allow: readonly string[];
    readonly status: "enforced" | "pending" | "none";
    readonly inbound?: "open" | "boat-only";
    readonly inboundAllow?: readonly string[];
    readonly pendingReason?: "host" | "transfer";
    readonly apiBound?: boolean | null;
    readonly source?: "environment" | "sandbox" | "default";
    readonly updatedAt: string | null;
}
export interface BoatNetworkPolicyRequest {
    readonly mode?: "open" | "deny" | "allow" | "environment";
    readonly allow?: readonly string[];
    readonly inbound?: "open" | "boat-only";
    readonly inboundAllow?: readonly string[];
    readonly inboundAllowAdd?: readonly string[];
}
export interface BoatSandboxInfo {
    readonly id: string;
    readonly name?: string;
    readonly state: string;
    readonly type?: string;
    readonly labels?: Readonly<Record<string, string>>;
    readonly createdAt?: string;
    readonly updatedAt?: string;
    readonly network?: BoatSandboxNetworkInfo;
    readonly error?: string | null;
    /** `shared`: every organization member can use it. `null` for a personal sandbox, which is always private. */
    readonly visibility?: "shared" | "private" | null;
    /** When Boat deleted the stopped sandbox's snapshot data. A resume then fails. */
    readonly dataExpiredAt?: string | null;
    /** What this API key may do. `view`: a teammate's private sandbox, which it can see and not use. */
    readonly access?: "owner" | "use" | "view";
}
export interface BoatCreateSandboxRequest {
    readonly type?: BoatMachineType;
    readonly ttlSeconds?: number | null;
    readonly labels?: Readonly<Record<string, string>>;
    readonly env?: Readonly<Record<string, string>>;
    readonly environment?: string;
    readonly noEnv?: boolean;
    readonly keepFiles?: boolean;
    readonly snapshots?: boolean;
    readonly monitoring?: boolean;
    readonly network?: BoatNetworkPolicyRequest;
    readonly failFast?: boolean;
    readonly setupScript?: string;
    readonly name?: string;
    readonly visibility?: "private" | "shared";
    readonly org?: string;
    readonly from?: string;
}
export interface BoatResumeSandboxRequest {
    readonly failFast?: boolean;
    readonly type?: BoatMachineType;
    readonly env?: Readonly<Record<string, string>>;
    readonly environment?: string;
    readonly noEnv?: boolean;
    readonly keepFiles?: boolean;
    readonly ttlSeconds?: number | null;
}
export interface BoatForkSandboxRequest {
    readonly labels?: Readonly<Record<string, string>>;
    readonly failFast?: boolean;
    readonly monitoring?: boolean;
    readonly network?: BoatNetworkPolicyRequest;
    readonly env?: Readonly<Record<string, string>>;
    readonly noEnv?: boolean;
    readonly type?: BoatMachineType;
    readonly ttlSeconds?: number | null;
    readonly name?: string;
}
export interface BoatCommandRequest {
    readonly command: string;
    readonly cwd?: string;
    readonly env?: Readonly<Record<string, string>>;
    readonly stdin?: string;
    readonly user?: string;
    readonly timeoutSeconds?: number;
    readonly detached?: boolean;
    readonly stream?: boolean;
}
export interface BoatCommandResult {
    readonly exitCode: number;
    readonly stdout: string;
    readonly stderr: string;
    readonly timedOut: boolean;
    readonly signal?: string | null;
    readonly oomKilled?: boolean;
    readonly outputTruncated?: boolean;
}
export interface BoatDetachedCommand {
    readonly processId: string;
    readonly pid?: number;
    readonly commandId?: string;
}
export interface BoatCommandStatus {
    readonly processId: string;
    readonly status: "running" | "exited" | "lost" | string;
    readonly exitCode: number | null;
    readonly signal?: string | null;
    readonly timedOut: boolean;
    readonly stdout: string;
    readonly stderr: string;
    readonly stdoutNextOffset?: number;
    readonly stderrNextOffset?: number;
    readonly more?: boolean;
    readonly outputTruncated?: boolean;
}
export type BoatCommandAttachFrame = {
    readonly type: "attached";
    readonly processId?: number;
    readonly stdoutOffset?: number;
    readonly stderrOffset?: number;
} | {
    readonly type: "stdout" | "stderr";
    readonly data: string;
    readonly nextOffset?: number;
} | {
    readonly type: "heartbeat";
} | {
    readonly type: "exit";
    readonly status?: "running" | "exited" | "lost";
    readonly exitCode?: number | null;
    readonly signal?: string | null;
    readonly stdoutOffset?: number;
    readonly stderrOffset?: number;
} | {
    readonly type: "reconnect";
    readonly stdoutOffset?: number;
    readonly stderrOffset?: number;
} | {
    readonly type: "error";
    readonly error?: string;
    readonly message?: string;
    readonly stdoutOffset?: number;
    readonly stderrOffset?: number;
};
export interface BoatDesktopUrlOptions extends BoatRequestOptions {
    readonly vnc?: boolean;
    readonly publicAccess?: boolean;
    readonly theme?: "light" | "dark";
    readonly pollMs?: number;
}
export interface BoatDesktopUrl {
    readonly desktopUrl: string;
    readonly mode: string;
}
export interface BoatHostPortOptions extends BoatRequestOptions {
    readonly port: number;
    readonly public?: boolean;
    readonly localhost?: boolean;
    readonly title?: string;
}
export interface BoatHostedPort {
    readonly port: number;
    readonly url: string;
    readonly access: "private" | "public" | string;
    readonly isProtected: boolean;
    readonly localhost: boolean;
}
export interface BoatSavedSnapshot {
    readonly name: string;
    readonly status: "saving" | "ready" | "failed" | string;
    readonly error?: string;
    readonly sourceSandboxId?: string;
    readonly snapshotId?: string;
    readonly type?: string;
    readonly sizeBytes?: number;
    readonly createdAt?: string;
}
export interface BoatSignedFileUrl {
    readonly url: string;
    readonly method: "GET" | "PUT";
    readonly path: string;
    readonly expiresAt?: string;
}
export declare class BoatError extends Error {
    readonly status: number;
    readonly code?: string;
    readonly retryable?: boolean;
    constructor(message: string, status: number, options?: {
        readonly code?: string;
        readonly retryable?: boolean;
        readonly cause?: unknown;
    });
}
export declare function boatApiKey(env?: Readonly<Record<string, string | undefined>>): string | undefined;
export declare function boatConfigured(env?: Readonly<Record<string, string | undefined>>): boolean;
export declare function boatBaseUrl(env?: Readonly<Record<string, string | undefined>>): string;
/** Maps Boat status to its lifecycle. Recoverable states retain the existing machine binding. */
export declare function normalizeBoatState(rawState: string | undefined): BoatLifecycleState;
export declare function isBoatNotFoundError(error: unknown): boolean;
export declare function isBoatInvalidPathError(error: unknown): boolean;
export declare function isBoatDirectoryError(error: unknown): boolean;
export declare function isBoatTransientRetryableError(error: unknown): boolean;
export declare class BoatClient {
    private readonly configuredApiKey?;
    private readonly configuredBaseUrl?;
    private readonly configuredOrg?;
    private readonly fetcher;
    constructor(config?: BoatClientConfig);
    private resolveAuth;
    private baseHeaders;
    requestJson<T>(method: string, route: string, options?: BoatRequestOptions & {
        readonly body?: unknown;
        readonly headers?: Record<string, string>;
        readonly allowStatuses?: readonly number[];
    }): Promise<{
        readonly status: number;
        readonly data: T;
    }>;
    getSandbox(sandboxId: string, options?: BoatRequestOptions): Promise<BoatSandboxInfo | null>;
    listSandboxes(params?: {
        readonly labels?: Readonly<Record<string, string>>;
        readonly state?: string;
        readonly name?: string;
        readonly namePrefix?: string;
        readonly limit?: number;
        readonly cursor?: string;
    }, options?: BoatRequestOptions): Promise<BoatSandboxInfo[]>;
    createSandbox(request: BoatCreateSandboxRequest, options?: BoatRequestOptions & {
        readonly idempotencyKey?: string;
    }): Promise<BoatSandboxInfo>;
    resumeSandbox(sandboxId: string, request?: BoatResumeSandboxRequest, options?: BoatRequestOptions): Promise<BoatSandboxInfo>;
    stopSandbox(sandboxId: string, request?: {
        readonly force?: boolean;
    }, options?: BoatRequestOptions): Promise<BoatSandboxInfo | null>;
    deleteSandbox(sandboxId: string, options?: BoatRequestOptions): Promise<void>;
    /**
     * Makes an organization sandbox private at once, so only its creator can
     * use it. Only the creator may call it. A no-op on a private sandbox.
     */
    unshareSandbox(sandboxId: string, options?: BoatRequestOptions): Promise<void>;
    forkSandbox(sandboxId: string, request?: BoatForkSandboxRequest, options?: BoatRequestOptions): Promise<BoatSandboxInfo>;
    recoverSandbox(sandboxId: string, options?: BoatRequestOptions): Promise<BoatSandboxInfo>;
    /**
     * Polls until `sandboxId` reaches `running`. With `autoResume`, resumes it
     * once when it is stopped or in `error`. Boat brings an errored sandbox back
     * from its newest snapshot, so writes after that snapshot are lost.
     */
    waitUntilReady(sandboxId: string, options?: BoatRequestOptions & {
        readonly pollMs?: number;
        readonly autoResume?: boolean;
        readonly resumeOptions?: BoatResumeSandboxRequest;
    }): Promise<BoatSandboxInfo>;
    /**
     * Mints a fresh secret-bearing live desktop / noVNC URL.
     * Never log or persist the returned `desktopUrl`: it carries a secret `_token`.
     */
    mintDesktopUrl(sandboxId: string, options?: BoatDesktopUrlOptions): Promise<BoatDesktopUrl>;
    hostPort(sandboxId: string, options: BoatHostPortOptions): Promise<BoatHostedPort>;
    getNetworkPolicy(sandboxId: string, options?: BoatRequestOptions): Promise<BoatSandboxNetworkInfo>;
    setNetworkPolicy(sandboxId: string, policy: BoatNetworkPolicyRequest, options?: BoatRequestOptions): Promise<BoatSandboxNetworkInfo>;
    /**
     * Waits for the command's exit code. Detached commands and timeouts above 30 seconds use a tracked
     * process tree. A lost exit status fails with command_status_unknown.
     */
    execCommand(sandboxId: string, request: BoatCommandRequest, options?: BoatRequestOptions & {
        readonly pollMs?: number;
        readonly maxOutputBytes?: number;
        readonly onStarted?: () => void;
    }): Promise<BoatCommandResult>;
    /**
     * Reads a detached command's output from its start until it ends. Stops the
     * command when the deadline passes, the signal aborts, or a read fails.
     */
    private followCommand;
    startDetachedCommand(sandboxId: string, request: Omit<BoatCommandRequest, "detached" | "stream">, options?: BoatRequestOptions): Promise<BoatDetachedCommand>;
    getCommandStatus(sandboxId: string, processId: string, options?: BoatRequestOptions & {
        readonly tailBytes?: number;
        readonly stdoutOffset?: number;
        readonly stderrOffset?: number;
    }): Promise<BoatCommandStatus>;
    /**
     * Stops a detached command and every process it started: `SIGTERM`, then
     * `SIGKILL` after 5 seconds. `signaled` is `false` when the command had
     * already ended, and `undefined` when Boat no longer knows the process.
     */
    stopCommand(sandboxId: string, processId: string, options?: BoatRequestOptions): Promise<{
        readonly signaled: boolean | undefined;
    }>;
    /**
     * Streams NDJSON `CommandAttachFrame` objects from a detached command,
     * automatically reconnecting when Boat emits a 10-minute `reconnect` frame.
     */
    streamCommand(sandboxId: string, processId: string, options?: {
        readonly stdoutOffset?: number;
        readonly stderrOffset?: number;
        readonly signal?: AbortSignal;
    }): AsyncGenerator<BoatCommandAttachFrame>;
    readFileBase64(sandboxId: string, filePath: string, options?: BoatRequestOptions): Promise<Buffer>;
    writeFileBase64(sandboxId: string, filePath: string, content: Uint8Array, options?: BoatRequestOptions): Promise<void>;
    createFolder(sandboxId: string, folderPath: string, options?: BoatRequestOptions): Promise<void>;
    deleteFile(sandboxId: string, filePath: string, options?: BoatRequestOptions & {
        readonly recursive?: boolean;
    }): Promise<void>;
    createDownloadUrl(sandboxId: string, filePath: string, options?: BoatRequestOptions & {
        readonly ttlSeconds?: number;
    }): Promise<BoatSignedFileUrl>;
    createUploadUrl(sandboxId: string, filePath: string, options?: BoatRequestOptions & {
        readonly ttlSeconds?: number;
    }): Promise<BoatSignedFileUrl>;
    downloadSignedUrl(url: string, options?: BoatRequestOptions): Promise<ReadableStream<Uint8Array> | Uint8Array>;
    uploadSignedUrl(url: string, content: Uint8Array, options?: BoatRequestOptions): Promise<void>;
    readArtifactBytes(sandboxId: string, filePath: string, options?: BoatRequestOptions & {
        readonly maxBytes?: number;
        readonly allowEmpty?: boolean;
    }): Promise<Buffer>;
    getSavedSnapshot(name: string, options?: BoatRequestOptions): Promise<BoatSavedSnapshot | null>;
    saveSavedSnapshot(sandboxId: string, name: string, options?: BoatRequestOptions): Promise<BoatSavedSnapshot>;
    deleteSavedSnapshot(name: string, options?: BoatRequestOptions): Promise<void>;
    waitSavedSnapshotReady(name: string, options?: BoatRequestOptions & {
        readonly pollMs?: number;
    }): Promise<BoatSavedSnapshot>;
}
export declare function createBoatClient(config?: BoatClientConfig): BoatClient;
