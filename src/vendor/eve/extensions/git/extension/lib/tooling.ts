// Copied from vercel/eve@5f2d01710af1, packages/eve-git/extension/lib/tooling.ts.
// Copyright 2026 Vercel, Inc. Apache-2.0; see src/vendor/eve/LICENSE. teve changed the import paths.
const TRUSTED_TOOLING_ROOT = "/usr/local/lib/eve-code";

export const GITHUB_TOOLING_PATHS = {
  ghReal: `${TRUSTED_TOOLING_ROOT}/gh`,
  trustedSignedCommit: `${TRUSTED_TOOLING_ROOT}/gh-signed-commit`,
} as const;
