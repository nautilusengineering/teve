// Copied from vercel/eve@53cecd7e58f1, packages/eve/src/public/sandbox/provider.ts.
// Copyright 2026 Vercel, Inc. Apache-2.0; see src/vendor/eve/LICENSE. teve changed the import paths.
export { defineSandboxProvider, } from "../../sandbox/provider.js";
export { SANDBOX_AGENT_ENV } from "../../execution/sandbox/session.js";
export { SandboxSessionGoneError } from "../../shared/sandbox-session-gone-error.js";
export { SandboxTemplateNotProvisionedError } from "../../shared/sandbox-template-error.js";
