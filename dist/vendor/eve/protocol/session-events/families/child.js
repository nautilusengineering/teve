// Copied from vercel/eve@53cecd7e58f1, packages/eve/src/protocol/session-events/families/child.ts.
// Copyright 2026 Vercel, Inc. Apache-2.0; see src/vendor/eve/LICENSE. teve changed the import paths.
import { z } from "zod";
import { conforming, envelopeOf, id } from "../common.js";
export const childSchemas = {
    "child.opened": envelopeOf("child.opened", conforming()(z.object({
        name: z.string(),
        owner: z.union([z.object({ callId: id }), z.object({ taskId: id })]),
        sessionId: id,
        stream: z.string(),
    }))),
    "child.sent": envelopeOf("child.sent", conforming()(z.object({ callId: id, childDeliveryId: id, sessionId: id }))),
};
