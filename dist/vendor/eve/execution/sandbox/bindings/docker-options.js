// Copied from vercel/eve@53cecd7e58f1, packages/eve/src/execution/sandbox/bindings/docker-options.ts.
// Copyright 2026 Vercel, Inc. Apache-2.0; see src/vendor/eve/LICENSE. teve changed the import paths.
import { createHash } from "node:crypto";
import { DEFAULT_EVE_SANDBOX_IMAGE } from "./eve-image.js";
export const DEFAULT_DOCKER_SANDBOX_IMAGE = DEFAULT_EVE_SANDBOX_IMAGE;
export function resolveDockerSandboxOptions(options = {}) {
    return {
        env: options.env ?? {},
        image: options.image ?? DEFAULT_DOCKER_SANDBOX_IMAGE,
        pullPolicy: options.pullPolicy ?? "if-not-present",
    };
}
export function createDockerSandboxOptionsHash(options) {
    return createHash("sha256")
        .update(JSON.stringify(dockerOptionsForHash(options)))
        .digest("hex")
        .slice(0, 20);
}
function dockerOptionsForHash(options) {
    return {
        env: sortStringRecord(options.env),
        image: options.image,
        pullPolicy: options.pullPolicy,
    };
}
function sortStringRecord(record) {
    return Object.fromEntries(Object.entries(record).sort(([left], [right]) => left.localeCompare(right)));
}
