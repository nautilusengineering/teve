// Copied from vercel/eve@53cecd7e58f1, packages/eve/src/protocol/session-events/families/task.ts.
// Copyright 2026 Vercel, Inc. Apache-2.0; see src/vendor/eve/LICENSE. teve changed the import paths.
import { z } from "zod";
import { conforming, envelopeOf, errorInfo, id, known } from "../common.js";
export const taskSchemas = {
    "task.ended": envelopeOf("task.ended", conforming()(z.object({
        error: errorInfo.optional(),
        outcome: known(),
        reason: z.string().optional(),
        taskId: id,
    }))),
    "task.started": envelopeOf("task.started", conforming()(z.object({
        kind: z.string(),
        name: z.string(),
        startedBy: z.object({ callId: id }),
        taskId: id,
    }))),
};
