import { type SandboxProvider, type SandboxProviderImplementation, type WithPrepareOption } from "../../vendor/eve/public/sandbox/provider.js";
import { type BoatClientConfig, type BoatMachineType } from "./client.js";
import { type BoatSandboxBindingStore } from "./binding.js";
import { type BoatSandboxExtensions, type BoatSandboxSession } from "./connection.js";
import type { BoatComputerBackend } from "./computer.js";
import type { BoatCuaDriverOptions } from "./cua.js";
import { type BoatSandboxNetworkPolicy } from "./network.js";
export type BoatIdlePolicy = "stop" | "keep";
export type BoatSessionEndPolicy = "delete" | "stop" | "keep";
export type BoatDeletePolicy = "delete" | "stop" | "detach";
export interface BoatSandboxBaseOptions extends BoatClientConfig {
    readonly type?: BoatMachineType;
    /** Seconds before Boat auto-archives an idle sandbox (`null` disables auto-stop). Default: 3600. */
    readonly ttlSeconds?: number | null;
    readonly environment?: string;
    /**
     * Withhold Boat account secrets/credentials from the sandbox.
     * Defaults to `true` unless `environment` is explicitly specified.
     */
    readonly noEnv?: boolean;
    /** Only with `from` and `noEnv: true`: retain third-party credential files from the snapshot. */
    readonly keepFiles?: boolean;
    /** Enable Boat background disk snapshots. Must remain `true` (default) for persistent/resumable machines. */
    readonly snapshots?: boolean;
    readonly monitoring?: boolean;
    readonly failFast?: boolean;
    /**
     * Persistent desktops default to private. Shared machines selected by key are made private. A shared
     * machine attached by ID requires explicit opt-in.
     */
    readonly visibility?: "private" | "shared";
    readonly from?: string;
    readonly setupScript?: string;
    readonly networkPolicy?: BoatSandboxNetworkPolicy;
    readonly env?: Readonly<Record<string, string>>;
    readonly labels?: Readonly<Record<string, string>>;
    readonly namespace?: string;
    readonly workspaceRoot?: string;
    readonly display?: string;
    readonly computerBackend?: BoatComputerBackend;
    readonly cuaDriver?: BoatCuaDriverOptions;
    /**
     * External atomic store mapping persistent `machineKey` values to Boat
     * sandbox IDs. It is set here and not per `open()`, because every worker
     * that resumes a session must read the same store.
     */
    readonly binding?: BoatSandboxBindingStore;
    /**
     * Action on `onSessionIdle`.
     * Defaults to `"stop"` for session sandboxes and `"keep"` for persistent (`machineKey` / `sandboxId`) machines.
     */
    readonly onIdle?: BoatIdlePolicy;
    /**
     * Action on `onSessionEnd` when a session completes, expires, or fails.
     * Defaults to `"delete"` for session sandboxes and `"keep"` for persistent (`machineKey` / `sandboxId`) machines.
     * A `machineKey` machine refuses `"delete"`.
     */
    readonly onEnd?: BoatSessionEndPolicy;
    /**
     * Explicit deletion defaults to detach for persistent machines. Only resetPersistentBoatMachine can
     * delete a machine shared by key.
     */
    readonly onDelete?: BoatDeletePolicy;
    readonly readyTimeoutMs?: number;
    readonly snapshotTimeoutMs?: number;
    readonly pollMs?: number;
    /** Maximum per-command timeout passed to Boat (1–600s). Default: 600. */
    readonly commandTimeoutSeconds?: number;
}
/** Environment options accepted by `BoatSandbox.environment(...)`. */
export type BoatSandboxEnvironmentOptions = WithPrepareOption<BoatSandboxBaseOptions, BoatSandboxSession>;
/** Per-open options accepted by `environment.open(...)` inside `defineSandbox(...)`. */
export interface BoatSandboxRuntimeOptions {
    /** Sessions using the same key share one persistent machine. Mutually exclusive with sandboxId. */
    readonly machineKey?: string;
    /**
     * Attaches an existing Boat sandbox. Its disk survives session end and explicit delete by default.
     * Mutually exclusive with machineKey.
     */
    readonly sandboxId?: string;
    readonly matchLabels?: Readonly<Record<string, string>>;
    readonly name?: string;
    readonly labels?: Readonly<Record<string, string>>;
    /**
     * Environment variables merged on top of the environment-level `env` when
     * this call creates the sandbox. Boat keeps them with the sandbox. They
     * have no effect on a sandbox that already exists.
     */
    readonly env?: Readonly<Record<string, string>>;
    readonly type?: BoatMachineType;
    readonly ttlSeconds?: number | null;
    readonly networkPolicy?: BoatSandboxNetworkPolicy;
    readonly noEnv?: boolean;
    readonly keepFiles?: boolean;
    readonly visibility?: "private" | "shared";
    readonly failFast?: boolean;
    readonly workspaceRoot?: string;
    readonly display?: string;
    readonly computerBackend?: BoatComputerBackend;
    readonly cuaDriver?: BoatCuaDriverOptions;
    readonly onIdle?: BoatIdlePolicy;
    readonly onEnd?: BoatSessionEndPolicy;
    readonly onDelete?: BoatDeletePolicy;
    /**
     * Replaces the `Idempotency-Key` that is derived from the machine's or the
     * session's labels. Every worker must pass the same value for the same sandbox.
     */
    readonly idempotencyKey?: string;
}
export type BoatSandboxPreparedArtifact = {
    readonly snapshotName?: string;
    readonly snapshotId?: string;
};
export type BoatSandboxMode = "session" | "machine" | "attached";
export type BoatSandboxSessionState = {
    readonly version: 1;
    readonly sandboxId: string;
    readonly mode: BoatSandboxMode;
    readonly persistent: boolean;
    readonly machineKey?: string;
    readonly workspaceRoot: string;
    readonly display?: string;
    readonly computerBackend?: BoatComputerBackend;
    readonly cuaSession?: string;
    /** Per-open `cuaDriver` settings. A resume in another worker has no `open()` options to read them from. */
    readonly cuaBinaryPath?: string;
    readonly cuaSocketPath?: string;
    readonly cuaMaxScreenshotBytes?: number;
    readonly visibility?: "private" | "shared";
    readonly onIdle: BoatIdlePolicy;
    readonly onEnd: BoatSessionEndPolicy;
    readonly onDelete: BoatDeletePolicy;
};
export declare function createBoatSandboxImplementation(envOptions?: BoatSandboxBaseOptions): SandboxProviderImplementation<BoatSandboxRuntimeOptions, BoatSandboxPreparedArtifact, BoatSandboxSessionState, BoatSandboxExtensions>;
/** Defines a Boat sandbox provider (optionally overriding defaults for testing or multi-org hosts). */
export declare function defineBoatSandboxProvider(defaults?: BoatSandboxBaseOptions): SandboxProvider<BoatSandboxEnvironmentOptions | undefined, BoatSandboxRuntimeOptions | undefined, BoatSandboxSession>;
/**
 * Sandbox provider backed by Boat (`boat.dev`) persistent Ubuntu VMs with
 * built-in X11 desktop streaming and computer-use capabilities.
 */
export declare const BoatSandbox: SandboxProvider<BoatSandboxEnvironmentOptions | undefined, BoatSandboxRuntimeOptions | undefined, BoatSandboxSession>;
