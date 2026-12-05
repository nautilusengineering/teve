// Copied from vercel/eve@53cecd7e58f1, packages/eve/src/client/client-error.ts.
// Copyright 2026 Vercel, Inc. Apache-2.0; see src/vendor/eve/LICENSE. teve changed the import paths.
import { EveError } from "../shared/eve-error.js";
import { isObject } from "../shared/guards.js";
import { SessionNotActiveError } from "../../../channels/shims/channel.js";
/**
 * Error thrown when the eve server returns a non-successful HTTP response.
 * Narrow with `ClientError.is(error)`.
 */
export class ClientError extends EveError {
    static errorName = "ClientError";
    /**
     * HTTP status code returned by the server.
     */
    status;
    /**
     * Raw response body text.
     */
    body;
    /**
     * Response headers, normalized to lowercase names.
     */
    headers;
    constructor(status, body, headers) {
        const normalizedHeaders = Object.freeze(Object.fromEntries(new Headers(headers).entries()));
        const contentType = normalizedHeaders["content-type"]?.toLowerCase();
        const parsed = parseJsonObject(body);
        let message = body || `Server returned ${status}.`;
        if (typeof parsed?.error === "string")
            message = parsed.error;
        else if (parsed === undefined && contentType?.includes("text/html")) {
            message = `Server returned ${status} with an HTML response. Check the eve route and development server configuration.`;
        }
        super(typeof parsed?.code === "string" ? parsed.code : "http_error", message);
        this.status = status;
        this.body = body;
        this.headers = normalizedHeaders;
    }
}
/**
 * Thrown by `ClientSession.send()`, `respond()`, `clear()`, and live stream connections when the server
 * answers `409 session_stranded`: another eve version built the session's owner, so it can never
 * execute on that deployment and new input is not delivered. Call `end()` on the session, then
 * create a new one. `stream({ follow: false })` still reads recorded history.
 */
export class ClientSessionStrandedError extends ClientError {
    static errorName = "ClientSessionStrandedError";
    /** The eve version that built the session, when it recorded one. */
    eveVersion;
    constructor(status, body, headers, details) {
        super(status, body, headers);
        this.eveVersion = details.eveVersion;
    }
}
export function createClientError(status, body, headers) {
    const parsed = status === 409 ? parseJsonObject(body) : undefined;
    if (parsed?.code === "session_not_active" || parsed?.code === "session_not_ready") {
        return new SessionNotActiveError({ retryable: parsed.code === "session_not_ready" });
    }
    if (parsed?.code !== "session_stranded")
        return new ClientError(status, body, headers);
    return new ClientSessionStrandedError(status, body, headers, {
        eveVersion: typeof parsed.eveVersion === "string" ? parsed.eveVersion : undefined,
    });
}
function parseJsonObject(body) {
    try {
        const parsed = JSON.parse(body);
        return isObject(parsed) ? parsed : undefined;
    }
    catch {
        return undefined;
    }
}
