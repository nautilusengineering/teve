// Copied from vercel/eve@53cecd7e58f1, packages/eve/src/client/health-schema.ts.
// Copyright 2026 Vercel, Inc. Apache-2.0; see src/vendor/eve/LICENSE. teve changed the import paths.
import { z } from "zod";

export const HealthResultSchema = z
  .object({
    ok: z.literal(true),
    status: z.literal("ready"),
    workflowId: z.string().min(1),
  })
  .strict();

export type { HealthResult } from "./health-types.js";
