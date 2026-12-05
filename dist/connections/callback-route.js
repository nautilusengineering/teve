// Adapted from execution/connections/callback-route.ts in vercel/eve@08034cde67d2.
// Copyright 2026 Vercel, Inc., Apache-2.0; see src/vendor/eve/LICENSE.
import { WorkflowUpdateFailedError } from "@temporalio/client";
import { ApplicationFailure } from "@temporalio/common";
import { readBoundedRequestBytes } from "../channels/server.js";
import { INLINE_SIGN_IN_CALLBACK_NAME_REQUIRED, INLINE_SIGN_IN_NONCE_PREFIX, SIGN_IN_CALLBACK_BYTES } from "../tool-auth-ref.js";
import { SIGN_IN_UPDATE } from "../types.js";
import { EVE_CONNECTION_CALLBACK_ROUTE_PATTERN, parseEveConnectionCallbackRoutePath, } from "../vendor/eve/protocol/routes.js";
import { buildAuthorizationCompletePage } from "../vendor/eve/runtime/connections/authorization-complete-page.js";
import { parseCallbackToken } from "./runtime.js";
export const CONNECTION_CALLBACK_ROUTES = ["GET", "POST"].map((method) => `${method} ${EVE_CONNECTION_CALLBACK_ROUTE_PATTERN}`);
const notPending = () => Response.json({ error: "Connection callback not pending.", ok: false }, { status: 404 });
const tooLarge = () => Response.json({ error: "Connection callback too large.", ok: false }, { status: 413 });
const LEGACY_CALLBACK_MAX_BYTES = 1024 * 1024;
async function readCallback(request, bounded) {
    const params = Object.fromEntries(new URL(request.url).searchParams);
    if (request.method === "GET" || request.method === "HEAD")
        return { params, method: request.method };
    const hasBody = request.body !== null;
    const raw = await readBoundedRequestBytes(request, bounded ? SIGN_IN_CALLBACK_BYTES : LEGACY_CALLBACK_MAX_BYTES);
    if (raw === undefined)
        return "too-large";
    const body = hasBody ? raw.toString("utf8") : undefined;
    if (body && (request.headers.get("content-type") ?? "").includes("application/x-www-form-urlencoded")) {
        Object.assign(params, Object.fromEntries(new URLSearchParams(body)));
    }
    return { params, method: request.method, ...(body !== undefined && { body }) };
}
/**
 * Creates the function that serves the sign-in callback route for every agent
 * of a Temporal namespace. It returns `undefined` for any other path. `teve
 * dev` and `teve start` serve it. A server of your own can call it with a `Request`.
 */
export function createConnectionCallbackRoutes(options) {
    return async (request) => {
        if (request.method !== "GET" && request.method !== "POST")
            return undefined;
        const found = parseEveConnectionCallbackRoutePath(new URL(request.url).pathname);
        if (found === undefined)
            return undefined;
        const token = parseCallbackToken(found.token);
        if (token === undefined || !token.sessionId.startsWith("teve:"))
            return notPending();
        const inline = token.nonce.startsWith(INLINE_SIGN_IN_NONCE_PREFIX);
        const callback = await readCallback(request, inline).catch(() => undefined);
        if (callback === "too-large")
            return tooLarge();
        if (callback === undefined)
            return notPending();
        const oversized = () => Buffer.byteLength(JSON.stringify(callback)) > SIGN_IN_CALLBACK_BYTES;
        if (inline && oversized())
            return tooLarge();
        const input = {
            attemptId: found.attemptId, nonce: token.nonce, ...(inline && { name: found.name }), callback,
        };
        const handle = options.client.workflow.getHandle(token.sessionId);
        try {
            await handle.executeUpdate(SIGN_IN_UPDATE, { args: [input] });
        }
        catch (error) {
            // Inline URLs minted before the nonce marker still work. Only the
            // workflow's matching pending attempt can request this retry.
            if (inline || !(error instanceof WorkflowUpdateFailedError) ||
                !(error.cause instanceof ApplicationFailure) || error.cause.type !== INLINE_SIGN_IN_CALLBACK_NAME_REQUIRED) {
                return notPending();
            }
            if (oversized())
                return tooLarge();
            try {
                await handle.executeUpdate(SIGN_IN_UPDATE, { args: [{ ...input, name: found.name }] });
            }
            catch {
                return notPending();
            }
        }
        return buildAuthorizationCompletePage(callback.params.error === undefined ? "authorized" : "failed");
    };
}
