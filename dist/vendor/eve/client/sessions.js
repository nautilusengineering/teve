// Copied from vercel/eve@53cecd7e58f1, packages/eve/src/client/sessions.ts.
// Copyright 2026 Vercel, Inc. Apache-2.0; see src/vendor/eve/LICENSE. teve changed the import paths.
import { ClientSession } from "./session.js";
/** Collection surface for explicitly creating or attaching ID-addressed sessions. */
export class ClientSessions {
    #context;
    /** Built by the eve client, which supplies its transport context. */
    constructor(context) {
        this.#context = context;
    }
    async create(input = {}) {
        if ("message" in input)
            return await ClientSession.create(this.#context, input);
        return { session: await ClientSession.prewarm(this.#context, input) };
    }
    /** Attaches a fixed handle to a known session ID without performing I/O. */
    attach(sessionId, options) {
        if (sessionId.length === 0)
            throw new Error("sessionId must be a non-empty string.");
        return new ClientSession(this.#context, {
            sessionId,
            inbox: options?.inbox,
            streamIndex: options?.streamIndex ?? 0,
        });
    }
}
