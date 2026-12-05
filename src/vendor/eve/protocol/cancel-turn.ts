// Copied from vercel/eve@53cecd7e58f1, packages/eve/src/protocol/cancel-turn.ts.
// Copyright 2026 Vercel, Inc. Apache-2.0; see src/vendor/eve/LICENSE. teve changed the import paths.
import { z } from "zod";

export type CancelTurnResult =
  | { readonly sessionId: string; readonly status: "accepted" }
  | { readonly status: "no_active_turn" };

export type CancelTurnResponse = CancelTurnResult & { readonly ok: true };

export const CancelTurnResponseSchema: z.ZodType<CancelTurnResponse> = z.discriminatedUnion(
  "status",
  [
    z.strictObject({
      ok: z.literal(true),
      sessionId: z.string().min(1),
      status: z.literal("accepted"),
    }),
    z.strictObject({ ok: z.literal(true), status: z.literal("no_active_turn") }),
  ],
);
