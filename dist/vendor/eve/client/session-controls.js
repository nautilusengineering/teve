// Copied from vercel/eve@53cecd7e58f1, packages/eve/src/client/session-controls.ts.
// Copyright 2026 Vercel, Inc. Apache-2.0; see src/vendor/eve/LICENSE. teve changed the import paths.
import { PrewarmResponseSchema } from "../protocol/prewarm-session.js";
import { createClientError } from "./client-error.js";
import { createClientUrl } from "./url.js";
import { DeliveryResponseSchema } from "../protocol/delivery.js";
import { createEveSessionCancelRoutePath, createEveSessionClearRoutePath, createEveSessionCompactRoutePath, createEveSessionEndRoutePath, createEveSessionRoutePath, } from "../protocol/routes.js";
const paths = {
    cancel: createEveSessionCancelRoutePath,
    clear: createEveSessionClearRoutePath,
    compact: createEveSessionCompactRoutePath,
    end: createEveSessionEndRoutePath,
};
export async function prewarmClientSession(input) {
    const response = await fetch(createClientUrl(input.context.baseUrl, createEveSessionRoutePath(input.sessionId)), {
        headers: await input.context.resolveHeaders(),
        method: "POST",
        signal: input.signal,
        redirect: input.context.redirect,
    });
    const text = await response.text();
    if (!response.ok)
        throw createClientError(response.status, text, response.headers);
    let payload;
    try {
        payload = JSON.parse(text);
    }
    catch {
        throw new Error(`Prewarm route returned invalid JSON (${response.status}).`);
    }
    const result = PrewarmResponseSchema.safeParse(payload);
    if (!result.success)
        throw new Error("Prewarm route returned an invalid response.");
    return { status: result.data.status };
}
export async function sendClientControl(input) {
    const { signal, turnId, reason } = input.options ?? {};
    const body = input.kind === "cancel" ? { turnId } : input.kind === "end" ? { reason } : {};
    const headers = await input.context.resolveHeaders();
    headers.set("content-type", "application/json");
    const response = await fetch(createClientUrl(input.context.baseUrl, paths[input.kind](input.sessionId)), {
        body: JSON.stringify(body),
        headers,
        method: "POST",
        signal,
        redirect: input.context.redirect,
    });
    const text = await response.text();
    if (!response.ok)
        throw createClientError(response.status, text, response.headers);
    let payload;
    try {
        payload = JSON.parse(text);
    }
    catch {
        throw new Error(`${input.kind} route returned invalid JSON (${response.status}).`);
    }
    const result = DeliveryResponseSchema.safeParse(payload);
    if (!result.success || result.data.sessionId !== input.sessionId)
        throw new Error(`${input.kind} route returned an invalid delivery receipt.`);
    return { sessionId: result.data.sessionId, deliveryId: result.data.deliveryId };
}
