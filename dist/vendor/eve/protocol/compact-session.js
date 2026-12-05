// Copied from vercel/eve@53cecd7e58f1, packages/eve/src/protocol/compact-session.ts.
// Copyright 2026 Vercel, Inc. Apache-2.0; see src/vendor/eve/LICENSE. teve changed the import paths.
import { z } from "zod";
export const CompactResponseSchema = z.discriminatedUnion("status", [
    z.object({
        ok: z.literal(true),
        sessionId: z.string().min(1),
        status: z.literal("accepted"),
    }),
    z.object({
        ok: z.literal(true),
        status: z.literal("no_active_session"),
    }),
]);
