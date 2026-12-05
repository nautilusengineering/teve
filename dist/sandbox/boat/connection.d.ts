import { type SandboxConnection } from "../../vendor/eve/public/sandbox/provider.js";
import type { SandboxSession } from "../../vendor/eve/shared/sandbox-session.js";
import { type BoatClient, type BoatDesktopUrl, type BoatDesktopUrlOptions, type BoatForkSandboxRequest, type BoatHostPortOptions, type BoatHostedPort, type BoatSandboxInfo, type BoatSandboxNetworkInfo, type BoatSavedSnapshot } from "./client.js";
import { type BoatComputerBackend, type BoatComputerController } from "./computer.js";
import { type BoatCuaDriver, type BoatCuaDriverOptions } from "./cua.js";
import { type BoatSandboxNetworkPolicy } from "./network.js";
export declare const BOAT_DEFAULT_WORKSPACE_ROOT = "/home/user/workspace";
export interface BoatSandboxExtensions {
    readonly sandboxId: string;
    readonly machineKey?: string;
    readonly persistent: boolean;
    /** Reads the live Boat sandbox metadata and state without waking it. */
    getInfo(options?: {
        readonly signal?: AbortSignal;
    }): Promise<BoatSandboxInfo | null>;
    /**
     * Mints a fresh secret-bearing live desktop / noVNC URL for human viewing
     * or taking control (e.g. completing a sign-in or 2FA prompt).
     * Never log or persist the returned URL.
     */
    getDesktopUrl(options?: BoatDesktopUrlOptions): Promise<BoatDesktopUrl>;
    /** Exposes a port inside the sandbox on a public HTTPS URL. */
    hostPort(options: BoatHostPortOptions): Promise<BoatHostedPort>;
    getNetworkPolicy(options?: {
        readonly signal?: AbortSignal;
    }): Promise<BoatSandboxNetworkInfo>;
    setNetworkPolicy(policy: BoatSandboxNetworkPolicy, options?: {
        readonly signal?: AbortSignal;
    }): Promise<void>;
    saveSnapshot(name: string, options?: {
        readonly wait?: boolean;
        readonly timeoutMs?: number;
        readonly pollMs?: number;
        readonly signal?: AbortSignal;
    }): Promise<BoatSavedSnapshot>;
    fork(options?: BoatForkSandboxRequest & {
        readonly signal?: AbortSignal;
    }): Promise<BoatSandboxInfo>;
    readonly cua: BoatCuaDriver;
    readonly computer: BoatComputerController;
}
/** Live sandbox capabilities exposed by a Boat environment. */
export type BoatSandboxSession = SandboxSession & BoatSandboxExtensions;
/** Returns true when `session` is a live {@link BoatSandboxSession}. */
export declare function isBoatSandboxSession(session: SandboxSession): session is BoatSandboxSession;
export declare function isBoatFileApiPath(absPath: string): boolean;
export declare function sanitizeBoatEnv(env: Readonly<Record<string, string>> | undefined): Record<string, string>;
export declare function ensureBoatWorkspaceRoot(client: BoatClient, sandboxId: string, workspaceRoot: string, signal?: AbortSignal): Promise<void>;
export interface CreateBoatConnectionOptions {
    readonly client: BoatClient;
    readonly sandboxId: string;
    readonly workspaceRoot?: string;
    readonly display?: string;
    readonly computerBackend?: BoatComputerBackend;
    readonly cuaDriver?: BoatCuaDriverOptions;
    readonly env?: Readonly<Record<string, string>>;
    readonly commandTimeoutSeconds?: number;
    readonly machineKey?: string;
    readonly persistent: boolean;
}
export declare function createBoatConnection(options: CreateBoatConnectionOptions): SandboxConnection<BoatSandboxExtensions>;
