// Copied from vercel/eve@53cecd7e58f1, packages/eve/src/execution/public-destination.ts.
// Copyright 2026 Vercel, Inc. Apache-2.0; see src/vendor/eve/LICENSE. teve changed the import paths.
import { lookup } from "node:dns";
import { isBlockedDestinationHost } from "../shared/network-address.js";
export class UnsafeDestinationError extends Error {
    constructor(message = "URL must not target localhost, private, link-local, or reserved IP addresses.") {
        super(message);
        this.name = "UnsafeDestinationError";
    }
}
export function assertPublicHostname(hostname, policy) {
    if (isBlockedDestinationHost(hostname, policy)) {
        throw new UnsafeDestinationError();
    }
}
export async function createPublicDispatcher(policy) {
    const { Agent, Dispatcher1Wrapper } = await import("undici");
    return new Dispatcher1Wrapper(new Agent({ connect: { lookup: createPublicLookup(policy) } }));
}
export function findUnsafeDestinationError(error) {
    if (error instanceof UnsafeDestinationError)
        return error;
    return error instanceof Error && error.cause instanceof UnsafeDestinationError
        ? error.cause
        : undefined;
}
export function fetchWithDispatcher(url, init) {
    const fetchWithUndici = fetch;
    return fetchWithUndici(url, init);
}
function createPublicLookup(policy) {
    return (hostname, lookupOptions, callback) => {
        lookup(hostname, { all: true, verbatim: true }, (error, addresses) => {
            if (error !== null) {
                callback(error, "", 0);
                return;
            }
            if (addresses.some(({ address }) => isBlockedDestinationHost(address, policy))) {
                callback(new UnsafeDestinationError(), "", 0);
                return;
            }
            const matchingAddresses = lookupOptions.family === undefined || lookupOptions.family === 0
                ? addresses
                : addresses.filter(({ family }) => family === lookupOptions.family);
            if (matchingAddresses.length === 0) {
                const error = new Error(`Unable to resolve URL hostname "${hostname}" in the requested IP family.`);
                Object.assign(error, { code: "ENOTFOUND" });
                callback(error, "", 0);
                return;
            }
            if (lookupOptions.all === true) {
                callback(null, matchingAddresses);
                return;
            }
            const selected = matchingAddresses[0];
            callback(null, selected.address, selected.family);
        });
    };
}
export async function readBoundedResponse(response, maxResponseSize) {
    const declaredLength = parseContentLength(response.headers.get("content-length"));
    if (declaredLength !== undefined && declaredLength > maxResponseSize) {
        await cancelResponseBody(response);
        throw new ResponseTooLargeError(maxResponseSize);
    }
    const body = await readBoundedBody(response, maxResponseSize);
    const responseBody = body.byteLength === 0 ? null : Uint8Array.from(body).buffer;
    return new Response(responseBody, {
        headers: response.headers,
        status: response.status,
        statusText: response.statusText,
    });
}
function parseContentLength(value) {
    if (value === null) {
        return undefined;
    }
    const parsed = Number.parseInt(value, 10);
    return Number.isFinite(parsed) && parsed >= 0 ? parsed : undefined;
}
async function readBoundedBody(response, maxResponseSize) {
    if (response.body === null) {
        return new Uint8Array();
    }
    const reader = response.body.getReader();
    const chunks = [];
    let byteLength = 0;
    try {
        while (true) {
            const { done, value } = await reader.read();
            if (done) {
                break;
            }
            byteLength += value.byteLength;
            if (byteLength > maxResponseSize) {
                await reader.cancel();
                throw new ResponseTooLargeError(maxResponseSize);
            }
            chunks.push(value);
        }
    }
    finally {
        reader.releaseLock();
    }
    const body = new Uint8Array(byteLength);
    let offset = 0;
    for (const chunk of chunks) {
        body.set(chunk, offset);
        offset += chunk.byteLength;
    }
    return body;
}
export async function cancelResponseBody(response) {
    try {
        await response.body?.cancel();
    }
    catch { }
}
export class ResponseTooLargeError extends Error {
    constructor(maxResponseSize) {
        super(`Response too large (exceeds ${maxResponseSize} bytes).`);
        this.name = "ResponseTooLargeError";
    }
}
