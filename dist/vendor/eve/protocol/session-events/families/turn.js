// Copied from vercel/eve@53cecd7e58f1, packages/eve/src/protocol/session-events/families/turn.ts.
// Copyright 2026 Vercel, Inc. Apache-2.0; see src/vendor/eve/LICENSE. teve changed the import paths.
import { z } from "zod";
import { cause, conforming, envelopeOf, errorInfo, id, known } from "../common.js";
import { traceContext } from "./session.js";
export const turnSchemas = {
    "turn.paused": envelopeOf("turn.paused", conforming()(z.object({ awaiting: z.array(z.object({ interactionId: id })), turnId: id }))),
    "turn.settled": envelopeOf("turn.settled", conforming()(z.object({
        cause: cause.optional(),
        error: errorInfo.optional(),
        outcome: known(),
        reply: z.array(id).optional(),
        turnId: id,
    }))),
    "turn.started": envelopeOf("turn.started", conforming()(z.object({
        cause,
        follows: id.nullable(),
        trace: traceContext.optional(),
        turnId: id,
    }))),
};
