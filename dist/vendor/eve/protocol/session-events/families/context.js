// Copied from vercel/eve@53cecd7e58f1, packages/eve/src/protocol/session-events/families/context.ts.
// Copyright 2026 Vercel, Inc. Apache-2.0; see src/vendor/eve/LICENSE. teve changed the import paths.
import { z } from "zod";
import { cause, conforming, envelopeOf, errorInfo, id, known } from "../common.js";
export const contextSchemas = {
    "context.settled": envelopeOf("context.settled", conforming()(z.object({
        changeId: id,
        error: errorInfo.optional(),
        kind: z.string(),
        outcome: known(),
        selects: z.object({ turnId: id }).nullable().optional(),
    }))),
    "context.started": envelopeOf("context.started", conforming()(z.object({
        cause: cause.optional(),
        changeId: id,
        kind: z.string(),
        trigger: z.object({ inputTokens: z.number().int().nonnegative() }).optional(),
        turnId: id.optional(),
    }))),
};
