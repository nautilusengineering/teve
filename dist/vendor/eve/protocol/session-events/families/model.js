// Copied from vercel/eve@c01bd20f4cd7, packages/eve/src/protocol/session-events/families/model.ts.
// Copyright 2026 Vercel, Inc. Apache-2.0; see src/vendor/eve/LICENSE. teve changed the import paths.
import { z } from "zod";
import { conforming, envelopeOf, errorInfo, id, known } from "../common.js";
const attempt = z.number().int().nonnegative();
const owner = conforming()(z.union([z.object({ turnId: id }), z.object({ changeId: id })]));
export const modelSchemas = {
    "model.requested": envelopeOf("model.requested", conforming()(z.object({ owner, runId: id }))),
    "model.retried": envelopeOf("model.retried", conforming()(z.object({ attempt, error: errorInfo, runId: id }))),
    "model.settled": envelopeOf("model.settled", conforming()(z.object({
        error: errorInfo.optional(),
        finishReason: z.string().optional(),
        generationId: z.string().optional(),
        outcome: known(),
        responseModelId: z.string().optional(),
        runId: id,
    }))),
    "model.started": envelopeOf("model.started", conforming()(z.object({ attempt, modelId: z.string(), runId: id }))),
};
