// Copied from vercel/eve@53cecd7e58f1, packages/eve/src/protocol/descendant-observation.ts.
// Copyright 2026 Vercel, Inc. Apache-2.0; see src/vendor/eve/LICENSE. teve changed the import paths.
export const DESCENDANT_MAX_DEPTH = 8;
export const DESCENDANT_MAX_SESSIONS = 128;
export const DESCENDANT_MAX_READS = 8;
export const EVE_OBSERVATION_KEY_HEADER = "x-eve-observation-key";
export function localObservationKey(sessionId) {
    return JSON.stringify(["local", sessionId]);
}
