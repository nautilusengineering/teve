// Copied from vercel/eve@53cecd7e58f1, packages/eve/src/public/sandbox/vercel.ts.
// Copyright 2026 Vercel, Inc. Apache-2.0; see src/vendor/eve/LICENSE. teve changed the import paths.
import type { SandboxNetworkPolicy } from "../../shared/sandbox-network-policy.js";
import type { SandboxSession } from "../../shared/sandbox-session.js";

/** Live sandbox capabilities exposed by a Vercel environment. */
export interface VercelSandboxSession extends SandboxSession {
  /** Name of the live Vercel Sandbox (stable across stop/resume for the session). */
  readonly name: string;
  /** Applies a firewall policy to the live Vercel Sandbox. */
  setNetworkPolicy(policy: SandboxNetworkPolicy): Promise<void>;
}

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
} from "./vercel-sandbox.js";
export { VERCEL_EVE_GIT_SANDBOX_IMAGE } from "../../execution/sandbox/bindings/eve-image.js";
