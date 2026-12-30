// Copied from vercel/eve@c01bd20f4cd7, packages/eve/src/protocol/session-events/common.ts.
// Copyright 2026 Vercel, Inc. Apache-2.0; see src/vendor/eve/LICENSE. teve changed the import paths.
import { z } from "zod";
export function conforming() {
    return (schema) => schema;
}
export function known() {
    return z.string();
}
export const id = z.string().min(1);
export const jsonValue = z.lazy(() => z.union([
    z.null(),
    z.boolean(),
    z.number(),
    z.string(),
    z.array(jsonValue),
    z.record(z.string(), jsonValue),
]));
export const jsonObject = z.record(z.string(), jsonValue);
export const scope = conforming()(z.object({
    changeId: id.optional(),
    runId: id.optional(),
    taskId: id.optional(),
    turnId: id.optional(),
}));
export const cause = conforming()(z.union([
    z.object({ deliveryId: id }),
    z.object({ turnId: id }),
    z.object({ taskId: id }),
    z.object({ callId: id }),
    z.object({ interactionId: id }),
    z.object({ responseId: id }),
    z.object({ changeId: id }),
    z.object({ policy: z.string() }),
    z.object({ hook: z.string() }),
]));
export const principal = conforming()(z.object({ id, issuer: z.string().optional(), type: z.string() }));
export const errorInfo = conforming()(z.object({
    code: z.string(),
    name: z.string().optional(),
    hint: z.string().optional(),
    id: z.string().optional(),
    message: z.string(),
}));
const count = z.number().int().nonnegative();
export const usage = conforming()(z.object({
    cacheReadTokens: count,
    cacheWriteTokens: count,
    costUsd: z.number().finite().nonnegative().optional(),
    inputTokens: count,
    outputTokens: count,
}));
export const valueReference = conforming()(z.object({
    mediaType: z.string().optional(),
    preview: z.string().optional(),
    ref: z.string().optional(),
    size: count.optional(),
    withheld: z.literal(true).optional(),
}));
export const userPart = conforming()(z.union([
    z.object({ kind: z.literal("text"), text: z.string() }),
    z.object({
        filename: z.string().optional(),
        kind: z.literal("file"),
        mediaType: z.string(),
        ref: z.string().optional(),
        size: count.optional(),
        unavailable: z.literal(true).optional(),
        url: z.string().optional(),
    }),
]));
export function envelopeOf(type, data) {
    return z.object({ data, scope: scope.optional(), type: z.literal(type) });
}
