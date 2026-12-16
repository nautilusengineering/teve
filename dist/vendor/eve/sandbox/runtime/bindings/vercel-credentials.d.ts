import type { VercelCreateOptions } from "./vercel-sdk-types.js";
export declare function getVercelSandboxFetch(createOptions: VercelCreateOptions): typeof globalThis.fetch;
export declare function getVercelSandboxCredentials(createOptions: VercelCreateOptions): Promise<VercelSandboxCredentials>;
export declare function resolveVercelSandboxCredentials(createOptions: VercelCreateOptions): Promise<VercelSandboxCredentials | Record<string, never>>;
export interface VercelSandboxCredentials {
    readonly projectId: string;
    readonly teamId: string;
    readonly token: string;
}
