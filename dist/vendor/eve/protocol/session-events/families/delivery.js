// Copied from vercel/eve@53cecd7e58f1, packages/eve/src/protocol/session-events/families/delivery.ts.
// Copyright 2026 Vercel, Inc. Apache-2.0; see src/vendor/eve/LICENSE. teve changed the import paths.
import { z } from "zod";
import { conforming, envelopeOf, id, principal, userPart, known } from "../common.js";
const deliverySource = conforming()(z.union([
    z.object({
        channel: z.string(),
        scheduleId: z.string().optional(),
        hook: z.string().optional(),
    }),
    z.object({ control: z.string() }),
    z.object({ callback: z.string() }),
]));
const importedMessage = conforming()(z.object({ id: z.string().optional(), role: z.enum(["user", "assistant"]), text: z.string() }));
export const deliverySchemas = {
    "delivery.admitted": envelopeOf("delivery.admitted", conforming()(z.object({
        deliveryId: id,
        principal: principal.optional(),
        source: deliverySource.optional(),
    }))),
    "delivery.consumed": envelopeOf("delivery.consumed", conforming()(z.object({
        deliveryId: id,
        history: z.array(importedMessage).optional(),
        parts: z.array(userPart),
        turnId: id,
    }))),
    "delivery.settled": envelopeOf("delivery.settled", conforming()(z.object({
        deliveryId: id,
        outcome: known(),
        reason: z.string().optional(),
        turnId: id.optional(),
    }))),
};
