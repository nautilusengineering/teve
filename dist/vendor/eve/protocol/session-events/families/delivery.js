// Copied from vercel/eve@c01bd20f4cd7, packages/eve/src/protocol/session-events/families/delivery.ts.
// Copyright 2026 Vercel, Inc. Apache-2.0; see src/vendor/eve/LICENSE. teve changed the import paths.
import { z } from "zod";
import { conforming, envelopeOf, id, jsonObject, jsonValue, principal, userPart, known, } from "../common.js";
const deliverySource = conforming()(z.union([
    z.object({
        channel: z.string(),
        scheduleId: z.string().optional(),
        hook: z.string().optional(),
    }),
    z.object({ control: z.string() }),
    z.object({ callback: z.string() }),
]));
const importedTextPart = conforming()(z.object({ text: z.string(), type: z.literal("text") }));
const importedFilePart = conforming()(z.object({
    filename: z.string().optional(),
    mediaType: z.string(),
    size: z.number().optional(),
    type: z.literal("file"),
    unavailable: z.literal(true).optional(),
    url: z.string().optional(),
}));
const importedToolPart = conforming()(z.union([
    z.object({
        error: z.never().optional(),
        input: jsonObject.optional(),
        name: z.string(),
        output: jsonValue,
        type: z.literal("tool"),
    }),
    z.object({
        error: z.string(),
        input: jsonObject.optional(),
        name: z.string(),
        output: z.never().optional(),
        type: z.literal("tool"),
    }),
]));
const importedPart = conforming()(z.union([importedTextPart, importedFilePart, importedToolPart]));
const importedMessage = conforming()(z.object({
    id: z.string().optional(),
    parts: z.array(importedPart).optional(),
    role: z.enum(["user", "assistant"]),
    text: z.string(),
}));
export const deliverySchemas = {
    "delivery.admitted": envelopeOf("delivery.admitted", conforming()(z.object({
        deliveryId: id,
        principal: principal.optional(),
        reply: z.literal(true).optional(),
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
