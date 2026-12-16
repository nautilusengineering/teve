// Copied from vercel/eve@c01bd20f4cd7, packages/eve/src/public/sandbox/vercel.ts.
// Copyright 2026 Vercel, Inc. Apache-2.0; see src/vendor/eve/LICENSE. teve changed the import paths.
export {
  VercelSandbox,
  type VercelSandboxEnvironmentOptions,
  type VercelSandboxRuntimeOptions,
} from "../../sandbox/providers/vercel.js";
export type {
  VercelSandboxCreateOptions,
  VercelSandboxMount,
  VercelSandboxMountMode,
  VercelSandboxMounts,
  VercelSandboxNetworkPolicyOptions,
  VercelSandboxSession,
} from "../../sandbox/contracts/vercel-sandbox.js";
export { VERCEL_EVE_GIT_SANDBOX_IMAGE } from "../../sandbox/runtime/bindings/eve-image.js";
