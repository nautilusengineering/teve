// Copied from vercel/eve@c01bd20f4cd7, packages/eve/src/protocol/session-events/families/data.ts.
// Copyright 2026 Vercel, Inc. Apache-2.0; see src/vendor/eve/LICENSE. teve changed the import paths.
import { z } from "zod";
import { conforming, envelopeOf, id, jsonValue } from "../common.js";
const dataPayloadSchema = conforming()(z.object({
    id: id.optional(),
    kind: z.string().min(1),
    value: jsonValue,
}));
export const dataSchemas = {
    "data.emitted": envelopeOf("data.emitted", dataPayloadSchema),
};
