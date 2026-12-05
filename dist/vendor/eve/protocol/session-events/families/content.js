// Copied from vercel/eve@53cecd7e58f1, packages/eve/src/protocol/session-events/families/content.ts.
// Copyright 2026 Vercel, Inc. Apache-2.0; see src/vendor/eve/LICENSE. teve changed the import paths.
import { z } from "zod";
import { conforming, envelopeOf, id, jsonValue, valueReference } from "../common.js";
export const contentSchemas = {
    "content.completed": envelopeOf("content.completed", conforming()(z.object({
        fallbackText: z.string().optional(),
        interrupted: z.literal(true).optional(),
        kind: z.string(),
        mediaType: z.string().optional(),
        partId: id,
        phase: z.string(),
        runId: id.optional(),
        value: jsonValue.optional(),
        valueRef: valueReference.optional(),
    }))),
};
export const contentProgressSchemas = {
    "content.delta": envelopeOf("content.delta", conforming()(z.object({ delta: z.string(), kind: z.string().optional(), partId: id }))),
};
