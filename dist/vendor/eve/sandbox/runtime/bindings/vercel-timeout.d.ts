import type { VercelSandbox } from "./vercel-sdk-types.js";
export declare function createVercelTimeout(sandbox: VercelSandbox): {
    acquire: (signal?: AbortSignal) => Promise<() => void>;
    run<Result>(operation: () => Promise<Result>, signal?: AbortSignal): Promise<Result>;
    close(): Promise<void>;
};
