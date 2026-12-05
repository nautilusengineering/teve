// Copied from vercel/eve@53cecd7e58f1, packages/eve/src/protocol/session-events/families/interaction.ts.
// Copyright 2026 Vercel, Inc. Apache-2.0; see src/vendor/eve/LICENSE. teve changed the import paths.
import { z } from "zod";
import { cause, conforming, envelopeOf, id, jsonValue, known } from "../common.js";
const subject = conforming()(z.union([
    z.object({ callId: id }),
    z.object({ turnId: id }),
    z.object({ taskId: id }),
    z.object({ responseId: id }),
]));
export const interactionRequestSchema = conforming()(z.object({
    allowFreeform: z.boolean().optional(),
    display: known().optional(),
    initialOptionId: z.string().optional(),
    kind: known(),
    link: z.object({ label: z.string().optional(), url: z.string() }).optional(),
    options: z
        .array(z.object({
        description: z.string().optional(),
        id: z.string(),
        label: z.string(),
        style: known().optional(),
    }))
        .optional(),
    prompt: z.string(),
    signIn: z
        .object({
        callbackUrl: z.string().optional(),
        displayName: z.string().optional(),
        expiresAt: z.string().optional(),
        grant: z.string().optional(),
        instructions: z.string().optional(),
        name: z.string(),
        principal: z
            .object({ id: z.string().optional(), issuer: z.string().optional(), type: z.string() })
            .optional(),
        url: z.string().optional(),
        userCode: z.string().optional(),
        waitsOn: z.string().optional(),
    })
        .optional(),
    title: z.string().optional(),
}));
export const interactionSchemas = {
    "interaction.opened": envelopeOf("interaction.opened", conforming()(z.object({
        audience: z.object({ principalIds: z.array(z.string()) }).optional(),
        interactionId: id,
        origin: z
            .object({
            call: z
                .object({ callId: id, input: jsonValue.optional(), name: z.string() })
                .optional(),
            interactionId: id,
            sessionId: id,
        })
            .optional(),
        request: interactionRequestSchema,
        subject,
    }))),
    "interaction.settled": envelopeOf("interaction.settled", conforming()(z.object({
        cause: cause.optional(),
        interactionId: id,
        outcome: known(),
        reason: z.string().optional(),
        response: z.record(z.string(), jsonValue).optional(),
    }))),
};
