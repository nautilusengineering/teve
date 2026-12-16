import type { VercelCreateOptions, VercelModule, VercelSandbox } from "./vercel-sdk-types.js";
export declare function deleteNamedVercelSandbox(input: {
    readonly createOptions: VercelCreateOptions;
    readonly sandboxModule: VercelModule;
    readonly sandboxName: string;
    readonly signal?: AbortSignal;
}): Promise<void>;
export declare function deleteUnusableVercelSandbox(input: {
    readonly createOptions: VercelCreateOptions;
    readonly sandboxModule: VercelModule;
    readonly sandboxName: string;
}): Promise<void>;
export declare function stopVercelSandbox(sandbox: VercelSandbox, signal?: AbortSignal): Promise<void>;
