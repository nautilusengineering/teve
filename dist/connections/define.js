import { normalizeAuthorizationSpec } from "../vendor/eve/shared/validate-authorization.js";
/**
 * Defines an MCP connection. Adapted from
 * public/definitions/connections/mcp.ts in vercel/eve@08034cde67d2 (Copyright
 * 2026 Vercel, Inc., Apache-2.0; see src/vendor/eve/LICENSE).
 */
export function defineMcpClientConnection(definition) {
    if (definition.auth !== undefined && typeof definition.auth !== "function") {
        definition.auth = normalizeAuthorizationSpec(definition.auth, "defineMcpClientConnection:");
    }
    return definition;
}
