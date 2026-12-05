// Copied from vercel/eve@53cecd7e58f1, packages/eve/src/protocol/session-events/families/session.ts.
// Copyright 2026 Vercel, Inc. Apache-2.0; see src/vendor/eve/LICENSE. teve changed the import paths.
import { z } from "zod";
import { cause, conforming, envelopeOf, errorInfo, id, known } from "../common.js";
export const traceContext = z.object({
    spanId: z.string(),
    traceFlags: z.number().int(),
    traceId: z.string(),
});
const sessionStartedData = conforming()(z.object({
    parent: z.object({ callId: id, sessionId: id }).optional(),
    predecessor: z.object({ sessionId: id }).optional(),
    runtime: z
        .object({
        agentId: z.string(),
        agentName: z.string().optional(),
        build: z
            .object({
            deployedAt: z.string().optional(),
            gitBranch: z.string().optional(),
            gitSha: z.string().optional(),
        })
            .optional(),
        eveVersion: z.string(),
    })
        .optional(),
    trace: traceContext.optional(),
}));
const sessionEndedData = conforming()(z.object({
    cause: cause.optional(),
    error: errorInfo.optional(),
    outcome: known(),
}));
export const sessionSchemas = {
    "session.ended": envelopeOf("session.ended", sessionEndedData),
    "session.started": envelopeOf("session.started", sessionStartedData),
};
