export { defineDynamic } from "../define.js";
export { defineMcpClientConnection, type McpClientConnectionDefinition } from "./define.js";
export {
  type ConnectionAuthorizationChallenge,
  ConnectionAuthorizationFailedError,
  type ConnectionAuthorizationFailedErrorOptions,
  ConnectionAuthorizationRequiredError,
  type ConnectionAuthorizationRequiredErrorOptions,
  isConnectionAuthorizationFailedError,
  isConnectionAuthorizationRequiredError,
} from "../vendor/eve/connections/errors.js";
export {
  type AuthorizationCallback,
  type AuthorizationDefinition,
  type ConnectionAuthDefinition,
  type ConnectionAuthResolver,
  type ConnectionCallbackContext,
  type ConnectionPrincipal,
  defineInteractiveAuthorization,
  type HeadersDefinition,
  type InteractiveAuthorizationDefinition,
  type NonInteractiveAuthorizationDefinition,
  type TokenResult,
  type ToolFilterDefinition,
} from "../vendor/eve/shared/connection-types.js";
