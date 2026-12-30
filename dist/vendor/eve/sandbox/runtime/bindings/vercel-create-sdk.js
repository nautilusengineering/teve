// Copied from vercel/eve@c01bd20f4cd7, packages/eve/src/sandbox/runtime/bindings/vercel-create-sdk.ts.
// Copyright 2026 Vercel, Inc. Apache-2.0; see src/vendor/eve/LICENSE. teve changed the import paths.
import { getVercelSandboxFetch, resolveVercelSandboxCredentials, } from "./vercel-credentials.js";
import { VERCEL_EVE_SANDBOX_IMAGE } from "./eve-image.js";
export async function createVercelEveImageSandbox(input) {
    const { image, runtime: _runtime, source, ...createOptions } = input.createOptions;
    const options = {
        ...createOptions,
        ...(await resolveVercelSandboxCredentials(input.createOptions)),
        fetch: getVercelSandboxFetch(input.createOptions),
    };
    if (source?.type === "snapshot") {
        return await input.sandboxModule.Sandbox.create({ ...options, source });
    }
    return await input.sandboxModule.Sandbox.create({
        ...options,
        source,
        image: image ?? VERCEL_EVE_SANDBOX_IMAGE,
    });
}
