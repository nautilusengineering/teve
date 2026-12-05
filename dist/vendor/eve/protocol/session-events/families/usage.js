// Copied from vercel/eve@53cecd7e58f1, packages/eve/src/protocol/session-events/families/usage.ts.
// Copyright 2026 Vercel, Inc. Apache-2.0; see src/vendor/eve/LICENSE. teve changed the import paths.
import { z } from "zod";
import { conforming, envelopeOf, id, usage } from "../common.js";
export const usageSchemas = {
    "usage.recorded": envelopeOf("usage.recorded", conforming()(z.object({
        kind: z.string(),
        owner: z
            .union([z.object({ runId: id }), z.object({ callId: id }), z.object({ changeId: id })])
            .optional(),
        usage,
    }))),
};
