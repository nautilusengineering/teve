// Copied from vercel/eve@53cecd7e58f1, packages/eve/src/protocol/session-events/families/usage.ts.
// Copyright 2026 Vercel, Inc. Apache-2.0; see src/vendor/eve/LICENSE. teve changed the import paths.
import { z } from "zod";

import { conforming, envelopeOf, id, usage } from "../common.js";
import type { Envelope, Usage } from "../envelope.js";

/** What spent the usage. Absent for usage nothing owns, such as cache warming. */
export type UsageOwner =
  | { readonly runId: string }
  | { readonly callId: string }
  | { readonly changeId: string };

/** The payload of `usage.recorded`: tokens and cost spent, and what spent them. */
export interface UsageRecordedData {
  readonly owner?: UsageOwner;
  /** Open: `model` today. */
  readonly kind: "model" | (string & {});
  readonly usage: Usage;
}

/** The fact recording usage, such as a model run's tokens. */
export type UsageRecorded = Envelope<"usage.recorded", UsageRecordedData>;
/** Any fact in the `usage` family. */
export type UsageFact = UsageRecorded;

export const usageSchemas = {
  "usage.recorded": envelopeOf(
    "usage.recorded",
    conforming<UsageRecordedData>()(
      z.object({
        kind: z.string(),
        owner: z
          .union([z.object({ runId: id }), z.object({ callId: id }), z.object({ changeId: id })])
          .optional(),
        usage,
      }),
    ),
  ),
};
