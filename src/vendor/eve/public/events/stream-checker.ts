// Copied from vercel/eve@53cecd7e58f1, packages/eve/src/public/events/stream-checker.ts.
// Copyright 2026 Vercel, Inc. Apache-2.0; see src/vendor/eve/LICENSE. teve changed the import paths.
import {
  createStreamChecker as createConfiguredChecker,
  type StreamChecker,
} from "../../protocol/session-events/checker.js";

/**
 * Checks a session stream against its lifecycle rules, one stored line at a time, from its
 * first line. It checks how facts relate, not their fields: records are read as their types
 * describe them.
 */
export function createStreamChecker(): StreamChecker {
  return createConfiguredChecker();
}
