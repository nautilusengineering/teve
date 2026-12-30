import type { VercelCreateOptions, VercelModule, VercelSandbox } from "./vercel-sdk-types.js";
export declare function getNamedVercelSandbox(input: {
    readonly createOptions: VercelCreateOptions;
    readonly sandboxModule: VercelModule;
    readonly sandboxName: string;
}): Promise<VercelSandbox | null>;
export declare function isVercelSnapshotCreated(input: {
    readonly createOptions: VercelCreateOptions;
    readonly sandboxModule: VercelModule;
    readonly snapshotId: string;
}): Promise<boolean>;
