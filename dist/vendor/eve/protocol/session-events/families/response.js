// Copied from vercel/eve@53cecd7e58f1, packages/eve/src/protocol/session-events/families/response.ts.
// Copyright 2026 Vercel, Inc. Apache-2.0; see src/vendor/eve/LICENSE. teve changed the import paths.
import { z } from "zod";
import { conforming, envelopeOf, id, known } from "../common.js";
export const responseSchemas = {
    "response.admitted": envelopeOf("response.admitted", conforming()(z.object({ responseId: id }))),
    "response.settled": envelopeOf("response.settled", conforming()(z.object({
        outcome: known(),
        reason: z.string().optional(),
        responseId: id,
    }))),
    "response.submitted": envelopeOf("response.submitted", conforming()(z.object({
        deliveryId: id,
        interactionId: id,
        responseId: id,
        value: z
            .object({ optionId: z.string().optional(), text: z.string().optional() })
            .optional(),
    }))),
};
