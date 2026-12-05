import type { AuthorizationDefinition, ConnectionAuthorizationContext } from "../vendor/eve/shared/connection-types.js";
export type { TokenResult } from "../vendor/eve/shared/connection-types.js";
export type ToolAuthDefinition = AuthorizationDefinition;
export type ToolAuthProvider = ToolAuthDefinition;
export interface ToolAuthOptions {
    readonly connection?: ConnectionAuthorizationContext;
    readonly displayName?: string;
    /** Identifies the authorization flow across passes of the same call. */
    readonly authKey?: string;
}
