import { RetryableError } from "../../../../../sandbox/shims/environment.js";
export declare function isVercelSandboxConnectionUnhealthyError(error: unknown): boolean;
export declare function toVercelRateLimitRetryableError(error: unknown, message?: string): RetryableError | undefined;
export declare function isVercelSnapshotUnavailableError(error: unknown): boolean;
export declare function isVercelSnapshotNotFoundError(error: unknown): boolean;
export declare function isVercelSandboxNameConflictError(error: unknown): boolean;
export declare function isVercelSandboxMissingError(error: unknown): boolean;
export declare function readVercelRateLimitRetryAfter(error: unknown): Date | undefined;
