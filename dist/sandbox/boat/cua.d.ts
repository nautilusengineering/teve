import { type BoatClient } from "./client.js";
export declare const BOAT_CUA_DRIVER_BINARY = "/opt/ascii/cua-driver/cua-driver";
export declare const BOAT_CUA_DRIVER_SOCKET = "/run/ascii-cua/driver.sock";
export declare const BOAT_CUA_DRIVER_SERVICE = "cua-driver.service";
export type BoatCuaImageMediaType = "image/png" | "image/jpeg" | "image/webp";
export interface BoatCuaDriverOptions {
    readonly binaryPath?: string;
    readonly socketPath?: string;
    /**
     * Default public `session` label injected into `cua-driver` calls that accept
     * `session` (so multi-call snapshots and browser bindings share one daemon
     * lifecycle). Must be nonempty and not `"default"`.
     */
    readonly session?: string;
    /** Maximum screenshot payload accepted from `--screenshot-out-file`. Default: 8 MiB. */
    readonly maxScreenshotBytes?: number;
}
export interface BoatCuaCallOptions {
    /**
     * Return the image a tool produces as `screenshot`. Default: `true`. With
     * `false`, the image is discarded. Either way the image never appears in
     * `data` or `rawText`.
     */
    readonly captureScreenshot?: boolean;
    /** Inject the controller's default `session` label when `args.session` is omitted. Default: `true`. */
    readonly injectSession?: boolean;
    readonly maxScreenshotBytes?: number;
    readonly timeoutMs?: number;
    readonly signal?: AbortSignal;
}
export interface BoatCuaScreenshot {
    readonly bytes: Buffer;
    readonly mediaType: BoatCuaImageMediaType;
}
export interface BoatCuaCallResult<Data = unknown> {
    readonly tool: string;
    /** Parsed JSON response when stdout is valid JSON; otherwise `rawText`. Holds no inline image data. */
    readonly data: Data;
    readonly rawText: string;
    readonly screenshot?: BoatCuaScreenshot;
}
export interface BoatCuaStatus {
    readonly available: boolean;
    readonly running: boolean;
    readonly binary: string | null;
    readonly socket: string | null;
    readonly output: string;
}
export interface BoatCuaToolSummary {
    readonly name: string;
    readonly summary: string;
}
export type BoatCuaTarget = {
    readonly kind: "window";
    readonly pid: number;
    readonly window_id: number;
} | {
    readonly kind: "desktop";
    readonly display_id: string;
};
export interface BoatCuaDriver {
    readonly session: string;
    status(options?: {
        readonly timeoutMs?: number;
        readonly signal?: AbortSignal;
    }): Promise<BoatCuaStatus>;
    doctor(options?: {
        readonly timeoutMs?: number;
        readonly signal?: AbortSignal;
    }): Promise<unknown>;
    restart(options?: {
        readonly timeoutMs?: number;
        readonly signal?: AbortSignal;
    }): Promise<void>;
    listTools(options?: {
        readonly timeoutMs?: number;
        readonly signal?: AbortSignal;
    }): Promise<BoatCuaToolSummary[]>;
    describe(toolName: string, options?: {
        readonly timeoutMs?: number;
        readonly signal?: AbortSignal;
    }): Promise<string>;
    call<Data = Record<string, unknown>>(toolName: string, args?: Readonly<Record<string, unknown>>, options?: BoatCuaCallOptions): Promise<BoatCuaCallResult<Data>>;
    startSession(args?: Readonly<Record<string, unknown>>, options?: BoatCuaCallOptions): Promise<BoatCuaCallResult>;
    endSession(args?: Readonly<Record<string, unknown>>, options?: BoatCuaCallOptions): Promise<BoatCuaCallResult>;
    getSession(args?: Readonly<Record<string, unknown>>, options?: BoatCuaCallOptions): Promise<BoatCuaCallResult>;
    listSessions(options?: BoatCuaCallOptions): Promise<BoatCuaCallResult>;
    getGuide(args?: Readonly<Record<string, unknown>>, options?: BoatCuaCallOptions): Promise<BoatCuaCallResult>;
    listApps(args?: Readonly<Record<string, unknown>>, options?: BoatCuaCallOptions): Promise<BoatCuaCallResult>;
    listWindows(args?: Readonly<Record<string, unknown>>, options?: BoatCuaCallOptions): Promise<BoatCuaCallResult>;
    getWindowState(args: Readonly<Record<string, unknown>>, options?: BoatCuaCallOptions): Promise<BoatCuaCallResult>;
    getDesktopState(args?: Readonly<Record<string, unknown>>, options?: BoatCuaCallOptions): Promise<BoatCuaCallResult>;
    getScreenSize(args?: Readonly<Record<string, unknown>>, options?: BoatCuaCallOptions): Promise<BoatCuaCallResult>;
    verifyState(args: Readonly<Record<string, unknown>>, options?: BoatCuaCallOptions): Promise<BoatCuaCallResult>;
    zoom(args: Readonly<Record<string, unknown>>, options?: BoatCuaCallOptions): Promise<BoatCuaCallResult>;
    launchApp(args: Readonly<Record<string, unknown>>, options?: BoatCuaCallOptions): Promise<BoatCuaCallResult>;
    killApp(args: Readonly<Record<string, unknown>>, options?: BoatCuaCallOptions): Promise<BoatCuaCallResult>;
    bringToFront(args: Readonly<Record<string, unknown>>, options?: BoatCuaCallOptions): Promise<BoatCuaCallResult>;
    setWindowFrame(args: Readonly<Record<string, unknown>>, options?: BoatCuaCallOptions): Promise<BoatCuaCallResult>;
    invokeMenu(args: Readonly<Record<string, unknown>>, options?: BoatCuaCallOptions): Promise<BoatCuaCallResult>;
    click(args: Readonly<Record<string, unknown>>, options?: BoatCuaCallOptions): Promise<BoatCuaCallResult>;
    doubleClick(args: Readonly<Record<string, unknown>>, options?: BoatCuaCallOptions): Promise<BoatCuaCallResult>;
    rightClick(args: Readonly<Record<string, unknown>>, options?: BoatCuaCallOptions): Promise<BoatCuaCallResult>;
    moveCursor(args: Readonly<Record<string, unknown>>, options?: BoatCuaCallOptions): Promise<BoatCuaCallResult>;
    drag(args: Readonly<Record<string, unknown>>, options?: BoatCuaCallOptions): Promise<BoatCuaCallResult>;
    scroll(args: Readonly<Record<string, unknown>>, options?: BoatCuaCallOptions): Promise<BoatCuaCallResult>;
    typeText(args: Readonly<Record<string, unknown>>, options?: BoatCuaCallOptions): Promise<BoatCuaCallResult>;
    pressKey(args: Readonly<Record<string, unknown>>, options?: BoatCuaCallOptions): Promise<BoatCuaCallResult>;
    hotkey(args: Readonly<Record<string, unknown>>, options?: BoatCuaCallOptions): Promise<BoatCuaCallResult>;
    setValue(args: Readonly<Record<string, unknown>>, options?: BoatCuaCallOptions): Promise<BoatCuaCallResult>;
    getBrowserState(args: Readonly<Record<string, unknown>>, options?: BoatCuaCallOptions): Promise<BoatCuaCallResult>;
    browserPrepare(args: Readonly<Record<string, unknown>>, options?: BoatCuaCallOptions): Promise<BoatCuaCallResult>;
    browserNavigate(args: Readonly<Record<string, unknown>>, options?: BoatCuaCallOptions): Promise<BoatCuaCallResult>;
    browserClick(args: Readonly<Record<string, unknown>>, options?: BoatCuaCallOptions): Promise<BoatCuaCallResult>;
    browserType(args: Readonly<Record<string, unknown>>, options?: BoatCuaCallOptions): Promise<BoatCuaCallResult>;
    browserPointer(args: Readonly<Record<string, unknown>>, options?: BoatCuaCallOptions): Promise<BoatCuaCallResult>;
    browserSelect(args: Readonly<Record<string, unknown>>, options?: BoatCuaCallOptions): Promise<BoatCuaCallResult>;
    browserDialog(args: Readonly<Record<string, unknown>>, options?: BoatCuaCallOptions): Promise<BoatCuaCallResult>;
    browserSetInputFiles(args: Readonly<Record<string, unknown>>, options?: BoatCuaCallOptions): Promise<BoatCuaCallResult>;
    browserDownload(args: Readonly<Record<string, unknown>>, options?: BoatCuaCallOptions): Promise<BoatCuaCallResult>;
    clipboardRead(args?: Readonly<Record<string, unknown>>, options?: BoatCuaCallOptions): Promise<BoatCuaCallResult>;
    clipboardWrite(args: Readonly<Record<string, unknown>>, options?: BoatCuaCallOptions): Promise<BoatCuaCallResult>;
    runSteps(args: Readonly<Record<string, unknown>>, options?: BoatCuaCallOptions): Promise<BoatCuaCallResult>;
    runScript(args: Readonly<Record<string, unknown>>, options?: BoatCuaCallOptions): Promise<BoatCuaCallResult>;
}
/** Validates a `cua-driver` MCP tool name (`snake_case`). */
export declare function assertCuaToolName(toolName: string): string;
/** Derives a safe, non-`default` `cua-driver` session label from a sandbox or machine identity. */
export declare function defaultCuaSessionLabel(seed: string): string;
/** Detects PNG / JPEG / WebP media type from raw file magic bytes. */
export declare function detectCuaImageMediaType(bytes: Uint8Array): BoatCuaImageMediaType;
/** Builds the shell preamble that locates the `cua-driver` binary and Boat socket safely. */
export declare function buildCuaResolverPreamble(options?: Pick<BoatCuaDriverOptions, "binaryPath" | "socketPath">): string;
/**
 * Passes Cua arguments on stdin and screenshots through an out file. An in-sandbox timeout also applies
 * if the caller loses its process ID.
 */
export declare function buildCuaCallCommand(input: {
    readonly toolName: string;
    readonly binaryPath?: string;
    readonly socketPath?: string;
    readonly screenshotOutFile?: string;
    readonly discardScreenshot?: boolean;
    readonly limitSeconds?: number;
}): string;
/**
 * Removes inline image data from a `cua-driver` result, so it cannot enter a
 * tool result and the workflow history behind it. Returns the first image
 * found under a known key, for the caller to return as a screenshot.
 */
export declare function stripCuaInlineImages(value: unknown): {
    readonly value: unknown;
    readonly image?: {
        readonly base64: string;
        readonly mediaType?: string;
    };
};
export declare function createBoatCuaDriver(client: BoatClient, sandboxId: string, options?: BoatCuaDriverOptions & {
    readonly sessionSeed?: string;
}): BoatCuaDriver;
