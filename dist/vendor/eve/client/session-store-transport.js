// Copied from vercel/eve@c01bd20f4cd7, packages/eve/src/client/session-store-transport.ts.
// Copyright 2026 Vercel, Inc. Apache-2.0; see src/vendor/eve/LICENSE. teve changed the import paths and backported Eve 1.31 session lifecycle behavior.
import { followClientSession, sendFollowedClientSession, } from "./session.js";
import { serializeOutputSchema } from "../shared/schema-emission.js";
function isSubagentReadable(value) {
    return (typeof value === "object" && value !== null && typeof Reflect.get(value, "agent") === "function");
}
export function createHttpSessionTransport(session) {
    return {
        id: session.id,
        subagents: session,
        openStream(options) {
            return followClientSession(session, {
                onCaughtUp: options.onCaughtUp,
                onPosition: options.onPosition,
                resolveHeaders: options.resolveHeaders,
                resolveReconnectPolicy: options.resolveReconnectPolicy,
                signal: options.signal,
                startIndex: options.startIndex,
            });
        },
        sendTurn: (input) => sendFollowedClientSession(session, input),
        cancel: (options) => session.cancel(options),
        clear: () => session.clear(),
        compact: () => session.compact(),
        end: () => session.end(),
        prepare: (signal) => session.prewarm({ signal }).then(() => undefined),
        readInbox: () => session.state.inbox,
    };
}
export function createHandleSessionTransport(handle) {
    let endedByCaller = false;
    return {
        id: handle.id,
        ...(isSubagentReadable(handle) && { subagents: handle }),
        async *openStream(options) {
            let nextIndex = options.startIndex ?? 0;
            let ended = false;
            for await (const event of handle.stream({
                follow: false,
                signal: options.signal,
                startIndex: options.startIndex,
            })) {
                if (options.signal.aborted)
                    return;
                yield event;
                if (typeof event.meta?.next === "number") {
                    nextIndex = event.meta.next;
                }
                else if (typeof event.meta?.position?.line === "number") {
                    nextIndex = Math.max(nextIndex, event.meta.position.line + 1);
                }
                if (event.type === "session.ended") {
                    ended = true;
                    break;
                }
            }
            options.onCaughtUp();
            if (ended || options.signal.aborted)
                return;
            for await (const event of handle.stream({
                follow: true,
                signal: options.signal,
                startIndex: nextIndex,
            })) {
                if (options.signal.aborted)
                    return;
                yield event;
                if (event.type === "session.ended")
                    break;
            }
        },
        async sendTurn(input) {
            const outputSchema = input.outputSchema === undefined
                ? undefined
                : serializeOutputSchema(input.outputSchema);
            if (input.message !== undefined) {
                return await handle.send(input.message, {
                    outputSchema,
                    turnPolicy: input.turnPolicy,
                });
            }
            return await handle.respond(input.answers ?? [], {
                outputSchema,
            });
        },
        cancel: (options) => handle.cancel(options),
        clear: () => handle.clear(),
        compact: () => handle.compact(),
        end: () => {
            endedByCaller = true;
            return handle.end();
        },
        dispose: () => (endedByCaller ? Promise.resolve() : handle.end().then(() => undefined)),
    };
}
