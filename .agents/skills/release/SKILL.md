---
name: release
description: Bump the teve package version and open a release PR against main so CI publishes to npm and creates the GitHub release. Use when asked to bump, cut, or publish a new teve release.
---

# Release

1. Start from fresh `origin/main` in a clean worktree (`git fetch origin main --tags`). Never disturb unrelated local changes.
2. Read the current version from `origin/main:package.json` and inspect commits since `v<current>` (`git log --oneline "v<current>"..origin/main`). Stop if there are no unreleased commits, or warn the user if `v<current>` is not tagged or published on npm yet.
3. Pick the requested version. If none is given, default to the next `patch` while on `0.x` (use `minor` for breaking changes or major shifts, and never bump to `1.0.0` unless asked). Confirm `@nautilusengineering/teve@<next>` is unpublished on npm (`npm view`) and `v<next>` does not exist on `origin`.
4. Check `git diff --stat "v<current>"..origin/main -- ':(glob)src/**/*workflow*.ts' test/fixtures/histories/`. If workflow commands changed without a new replay fixture, flag it before opening the PR.
5. Branch from `origin/main` (e.g. `release/<next>`) and update `"version"` in `package.json`. Search the old version (`git grep -Fn "<current>" -- . ':!dist' ':!pnpm-lock.yaml' ':!test/fixtures'`) and only touch true release-version sources (not `ui/package.json`, dependencies, or tests).
6. Run `pnpm guard:invariants` and `git diff --check` (skip `pnpm build` and `pnpm test` when only `package.json` changed; CI runs the full suite). Commit `Release <next>`, push, and open a PR against `main` titled `Release <next>` using `.github/pull_request_template.md`, listing the PRs/commits included since `v<current>`. Do not merge unless asked.
7. Once merged to `main`, `.github/workflows/ci.yml` runs `verify`, publishes `@nautilusengineering/teve@<next>` to npm (`npm publish --provenance --access public`), and creates the `v<next>` GitHub release. If asked to verify the release, watch the `main` CI run and confirm `npm view @nautilusengineering/teve@<next> version` and `gh release view "v<next>"`.

Never push directly to `main`, run `npm publish` locally, or create and push the `v<next>` tag manually — CI owns both on `main`.
