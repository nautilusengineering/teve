import { type AlsContext } from "../../../../sandbox/shims/context.js";
import { type SessionAuthContext } from "../../../../sandbox/shims/context.js";
import type { AuthorizationDefinition, ConnectionPrincipal } from "../../shared/connection-types.js";
export declare function principalKey(principal: ConnectionPrincipal): string;
export declare function resolveConnectionPrincipal(connectionName: string, authorization: AuthorizationDefinition, ctx?: AlsContext | undefined): ConnectionPrincipal;
export declare function resolveConnectionPrincipalFromAuth(connectionName: string, authorization: AuthorizationDefinition, current: SessionAuthContext | null | undefined, ctx?: AlsContext): ConnectionPrincipal;
export declare function isVercelDevelopmentUser(current: SessionAuthContext): boolean;
