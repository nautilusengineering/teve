// Copied from vercel/eve@5f2d01710af1, packages/eve-code/extension/hooks/authenticate.ts.
// Copyright 2026 Vercel, Inc. Apache-2.0; see src/vendor/eve/LICENSE. teve changed the import paths.
import { defineHook } from "@nautilusengineering/teve/hooks";
import extension from "../extension.js";
import { authenticateTurn } from "../lib/connect-authentication.js";
export default defineHook({
    events: {
        async "turn.started"(_event, ctx) {
            await authenticateTurn(extension.config, () => ctx.getSandbox());
        },
    },
});
