// Copied from vercel/eve@5f2d01710af1, packages/eve-git/extension/lib/sandbox.ts.
// Copyright 2026 Vercel, Inc. Apache-2.0; see src/vendor/eve/LICENSE. teve changed the import paths.
export {
  executeGitHubShell,
  GitHubCommandInputError,
  githubShellApproval,
  isGitHubCommandInputError,
  type GitHubCoAuthor,
  type GitHubConfig,
  type GitHubLeaseRule,
  type GitHubShellInput,
  type GitHubShellOutput,
} from "./github-shell.js";
export { DEFAULT_EVE_GIT_SANDBOX_IMAGE } from "@nautilusengineering/teve/sandbox/docker";
export { VERCEL_EVE_GIT_SANDBOX_IMAGE } from "@nautilusengineering/teve/sandbox/vercel";
