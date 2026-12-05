// Copied from vercel/eve@53cecd7e58f1, packages/eve/src/public/sandbox/docker.ts.
// Copyright 2026 Vercel, Inc. Apache-2.0; see src/vendor/eve/LICENSE. teve changed the import paths.
export {
  DockerSandbox,
  type DockerSandboxEnvironmentOptions,
  type DockerSandboxRuntimeOptions,
} from "../../sandbox/providers/docker.js";
export type {
  DockerSandboxNetworkPolicy,
  DockerSandboxPullPolicy,
  DockerSandboxSession,
} from "./docker-sandbox.js";
export { DEFAULT_EVE_GIT_SANDBOX_IMAGE } from "../../execution/sandbox/bindings/eve-image.js";
