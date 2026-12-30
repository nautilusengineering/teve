import type { SessionAuth } from "../../../sandbox/shims/context.js";
export declare function trackPrincipalScope<T>(run: () => T | Promise<T>): Promise<{
    readonly value: T;
    readonly used: boolean;
}>;
export declare function principalScope(auth: SessionAuth): string | null;
