import type { Approval } from "../approval/definition.js";
import type {
  ConnectionAuthDefinition,
  HeadersDefinition,
  ToolFilterDefinition,
} from "../vendor/eve/shared/connection-types.js";
import { normalizeAuthorizationSpec } from "../vendor/eve/shared/validate-authorization.js";

/** Declares an HTTP MCP connection. The filename supplies its name and auth resolves per caller. */
export interface McpClientConnectionDefinition {
  readonly approval?: Approval<Record<string, unknown>>;
  /** The MCP server's HTTP endpoint. It must support the Streamable HTTP or the SSE transport. */
  readonly url: string;
  readonly description: string;
  /**
   * How to get a token for the server. teve sends the token as
   * `Authorization: Bearer <token>`. A definition with `startAuthorization`
   * and `completeAuthorization` asks the person to sign in when no token exists.
   */
  auth?: ConnectionAuthDefinition;
  readonly headers?: HeadersDefinition;
  readonly tools?: ToolFilterDefinition;
  /** Set to false for a server that needs the older initialize handshake. */
  readonly protocolVersionDiscovery?: boolean;
}

/**
 * Defines an MCP connection. Adapted from
 * public/definitions/connections/mcp.ts in vercel/eve@08034cde67d2 (Copyright
 * 2026 Vercel, Inc., Apache-2.0; see src/vendor/eve/LICENSE).
 */
export function defineMcpClientConnection(definition: McpClientConnectionDefinition): McpClientConnectionDefinition {
  if (definition.auth !== undefined && typeof definition.auth !== "function") {
    definition.auth = normalizeAuthorizationSpec(definition.auth, "defineMcpClientConnection:");
  }
  return definition;
}
