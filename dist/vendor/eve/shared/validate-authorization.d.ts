import type { AuthorizationDefinition } from "./connection-types.js";
export declare function validateAuthorizationSpec(authorization: unknown, fieldName?: string): string | undefined;
export declare function normalizeAuthorizationSpec(authorization: unknown, prefix: string, fieldName?: string): AuthorizationDefinition;
export declare function assertAuthKey(authKey: string, label: string): string;
export declare function sanitizeScopeSegment(value: string): string;
