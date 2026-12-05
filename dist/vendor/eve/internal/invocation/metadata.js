// Copied from vercel/eve@53cecd7e58f1, packages/eve/src/internal/invocation/metadata.ts.
// Copyright 2026 Vercel, Inc. Apache-2.0; see src/vendor/eve/LICENSE. teve changed the import paths.
import { createHash } from "node:crypto";
import { principalIdentity } from "../../channel/principal-identity.js";
import { INVOCATION_OWNER_ATTRIBUTE, INVOCATION_TOKEN_ATTRIBUTE, } from "./attributes.js";
export { INVOCATION_OWNER_ATTRIBUTE, INVOCATION_TOKEN_ATTRIBUTE };
export function invocationOwnerKey(auth) {
    const identity = auth === null ? ["anonymous"] : principalIdentity(auth);
    return createHash("sha256").update(JSON.stringify(identity), "utf8").digest("hex");
}
export function buildInvocationAttributes(metadata) {
    return {
        [INVOCATION_OWNER_ATTRIBUTE]: metadata.ownerKey,
        [INVOCATION_TOKEN_ATTRIBUTE]: metadata.continuationToken,
    };
}
