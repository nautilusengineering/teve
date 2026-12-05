// Copied from vercel/eve@53cecd7e58f1, packages/eve/src/internal/invocation/metadata.ts.
// Copyright 2026 Vercel, Inc. Apache-2.0; see src/vendor/eve/LICENSE. teve changed the import paths.
import { createHash } from "node:crypto";

import { principalIdentity } from "../../channel/principal-identity.js";
import type { RunInput, SessionAuthContext } from "../../../../channels/shims/channel.js";
import {
  INVOCATION_OWNER_ATTRIBUTE,
  INVOCATION_TOKEN_ATTRIBUTE,
} from "./attributes.js";

export { INVOCATION_OWNER_ATTRIBUTE, INVOCATION_TOKEN_ATTRIBUTE };

type ExternalInvocationMetadata = NonNullable<RunInput["externalInvocation"]>;

export function invocationOwnerKey(auth: SessionAuthContext | null): string {
  const identity = auth === null ? ["anonymous"] : principalIdentity(auth);
  return createHash("sha256").update(JSON.stringify(identity), "utf8").digest("hex");
}

export function buildInvocationAttributes(
  metadata: ExternalInvocationMetadata,
): Readonly<Record<string, string>> {
  return {
    [INVOCATION_OWNER_ATTRIBUTE]: metadata.ownerKey,
    [INVOCATION_TOKEN_ATTRIBUTE]: metadata.continuationToken,
  };
}
