// Copied from vercel/eve@53cecd7e58f1, packages/eve/src/protocol/session-events/families/call.ts.
// Copyright 2026 Vercel, Inc. Apache-2.0; see src/vendor/eve/LICENSE. teve changed the import paths.
import { z } from "zod";
import { cause, conforming, envelopeOf, errorInfo, id, jsonValue, known, valueReference, } from "../common.js";
const owner = conforming()(z.union([z.object({ runId: id }), z.object({ callId: id }), z.object({ turnId: id })]));
export const clearedBySchema = conforming()(z.union([z.object({ policy: z.string() }), z.object({ interactionId: id })]));
export const callSchemas = {
    "call.requested": envelopeOf("call.requested", conforming()(z.object({
        callId: id,
        capability: z.object({
            kind: known(),
            name: z.string(),
            remote: z.literal(true).optional(),
            label: z.string().optional(),
            hidden: z.literal(true).optional(),
        }),
        input: jsonValue.optional(),
        inputError: errorInfo.optional(),
        inputRef: valueReference.optional(),
        owner,
    }))),
    "call.settled": envelopeOf("call.settled", conforming()(z.object({
        callId: id,
        cause: cause.optional(),
        error: errorInfo.optional(),
        outcome: known(),
        output: jsonValue.optional(),
        outputOf: z.object({ callId: id }).optional(),
        outputRef: valueReference.optional(),
        reason: z.string().optional(),
        label: z.string().optional(),
    }))),
    "call.started": envelopeOf("call.started", conforming()(z.object({ callId: id, clearedBy: clearedBySchema.optional(), taskId: id.optional() }))),
};
export const callProgressSchemas = {
    "call.input": envelopeOf("call.input", conforming()(z.object({
        callId: id,
        delta: z.string(),
        kind: known().optional(),
        name: z.string().optional(),
    }))),
    "call.progress": envelopeOf("call.progress", conforming()(z.object({ callId: id, output: jsonValue, label: z.string().optional() }))),
};
