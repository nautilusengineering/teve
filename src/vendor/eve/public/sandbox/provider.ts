// Copied from vercel/eve@53cecd7e58f1, packages/eve/src/public/sandbox/provider.ts.
// Copyright 2026 Vercel, Inc. Apache-2.0; see src/vendor/eve/LICENSE. teve changed the import paths.
export {
  defineSandboxProvider,
  type SandboxConnection,
  type SandboxIdentity,
  type SandboxIdleTimeoutOption,
  type SandboxJson,
  type SandboxPrepareContext,
  type SandboxPrepareOption,
  type SandboxProvider,
  type SandboxProviderDefinition,
  type SandboxProviderImplementation,
  type SandboxSessionContext,
  type SandboxSessionEndOptions,
  type SandboxSessionIdleOptions,
  type WithPrepareOption,
} from "../../sandbox/provider.js";
export type { SandboxDeleteOptions, SandboxProviderFiles } from "../../shared/sandbox-provider.js";
export { SANDBOX_AGENT_ENV } from "../../execution/sandbox/session.js";
export { SandboxSessionGoneError } from "../../shared/sandbox-session-gone-error.js";
export { SandboxTemplateNotProvisionedError } from "../../shared/sandbox-template-error.js";
