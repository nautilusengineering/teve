// Copied from vercel/eve@53cecd7e58f1, packages/eve/src/runtime/schedules/payload.ts.
// Copyright 2026 Vercel, Inc. Apache-2.0; see src/vendor/eve/LICENSE. teve changed the import paths.
import { z } from "zod";
const referenceSchema = z.string().min(1).max(2048);
const principalReferenceSchema = z
    .object({
    type: referenceSchema,
    authenticator: referenceSchema,
    issuer: referenceSchema.optional(),
    principalId: referenceSchema,
    subject: referenceSchema.optional(),
})
    .strict();
const payloadSchema = z
    .object({
    eve: z
        .object({ application: referenceSchema, collection: referenceSchema, version: z.literal(3) })
        .strict(),
    envelope: z
        .object({
        version: z.literal(3),
        payload: z.json(),
        scope: z.union([z.string().min(1), z.array(z.string().min(1)).min(1)]),
        principal: principalReferenceSchema,
    })
        .strict(),
})
    .strict();
export function createScheduleCollectionPayload(input) {
    return parseSchedulePayload({
        eve: { application: input.application, collection: input.collection, version: 3 },
        envelope: input.envelope,
    });
}
export function parseSchedulePayload(value, expected) {
    let snapshot;
    try {
        const json = JSON.stringify(value);
        if (json === undefined || Buffer.byteLength(json) > 64 * 1024)
            throw new Error();
        snapshot = JSON.parse(json);
    }
    catch {
        throw new Error("Invalid scheduled collection payload; recreate the schedule.");
    }
    const parsed = payloadSchema.safeParse(snapshot);
    if (!parsed.success)
        throw new Error("Invalid scheduled collection payload; recreate the schedule.");
    if (expected !== undefined &&
        (parsed.data.eve.application !== expected.application ||
            parsed.data.eve.collection !== expected.collection)) {
        throw new Error("Schedule identity changed; recreate the schedule.");
    }
    return parsed.data;
}
export async function validateSchedulePayload(schema, value) {
    const result = (await schema["~standard"].validate(value));
    if (result.issues !== undefined || !("value" in result))
        throw new Error(`Invalid schedule payload: ${result.issues?.map((issue) => issue.message).join("; ") ?? "schema validation failed"}.`);
    return result.value;
}
