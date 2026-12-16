import type { JustBashSandboxCreateOptions } from "../../contracts/just-bash-sandbox.js";
import { type SandboxConnection } from "../../../public/sandbox/provider.js";
type JustBashModule = typeof import("just-bash");
export interface BashSandbox extends SandboxConnection {
    captureState(): Promise<void>;
}
export declare function installJustBashModule(input: {
    readonly appRoot: string;
    readonly autoInstall: boolean;
}): Promise<JustBashModule>;
export declare function importJustBashModule(appRoot: string): Promise<JustBashModule>;
export declare function createBashSandbox(input: {
    readonly experimental?: JustBashSandboxCreateOptions["experimental"];
    readonly javascript?: boolean;
    readonly justBash: JustBashModule;
    readonly python?: boolean;
    resolveProjectPath(path: string): string;
    readonly rootPath: string;
    readonly storagePath: string;
}): Promise<BashSandbox>;
export {};
