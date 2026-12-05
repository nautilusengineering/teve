// Copied from vercel/eve@53cecd7e58f1, packages/eve/src/protocol/prewarm-session.ts.
// Copyright 2026 Vercel, Inc. Apache-2.0; see src/vendor/eve/LICENSE. teve changed the import paths.
import { z } from "zod";
/** Acceptance is durable, but does not mean the successor has activated. */
export type PrewarmSessionResult = {
  readonly status: "ready" | "accepted" | "unsupported" | "no_active_session";
};
export const PrewarmResponseSchema = z.object({
  ok: z.literal(true),
  status: z.enum(["ready", "accepted", "unsupported", "no_active_session"]),
});
