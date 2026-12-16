export declare const TEVE_DEV_ENV_FLAG = "TEVE_DEV";
export declare const isEveDevEnvironment: () => boolean;
export declare const isLocalDevelopmentServer: () => boolean;
export declare const EVE_PACKAGE_NAME = "teve";
export declare function resolveInstalledPackageInfo(): {
    name: string;
    version: string;
};
export declare const resolveSandboxCacheDirectory: (appRoot: string) => string;
export declare function withPackageUserAgent(inner?: typeof globalThis.fetch): typeof globalThis.fetch;
export declare class RetryableError extends Error {
    readonly retryAfter?: Date;
    constructor(message: string, options?: {
        readonly retryAfter?: Date;
    });
}
