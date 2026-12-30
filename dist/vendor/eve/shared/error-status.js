// Copied from vercel/eve@c01bd20f4cd7, packages/eve/src/shared/error-status.ts.
// Copyright 2026 Vercel, Inc. Apache-2.0; see src/vendor/eve/LICENSE. teve changed the import paths.
import { isObject } from "./guards.js";
export function* walkErrorChain(error) {
    let current = error;
    const seen = new Set();
    while (current !== undefined && current !== null && !seen.has(current)) {
        seen.add(current);
        yield current;
        if (!isObject(current) || !("cause" in current)) {
            return;
        }
        current = current.cause;
    }
}
export function readHttpStatus(error) {
    for (const candidate of walkErrorChain(error)) {
        if (!isObject(candidate)) {
            continue;
        }
        const status = readStatusField(candidate);
        if (status !== undefined) {
            return status;
        }
        const response = candidate.response;
        if (isObject(response)) {
            const responseStatus = readStatusField(response);
            if (responseStatus !== undefined) {
                return responseStatus;
            }
        }
        if (typeof candidate.message === "string") {
            const match = /\bHTTP\s+(\d{3})\b/u.exec(candidate.message);
            if (match?.[1] !== undefined) {
                return Number(match[1]);
            }
            const transportMatch = /\bTransport Error:\s*(\d{3})\b/u.exec(candidate.message);
            if (transportMatch?.[1] !== undefined) {
                return Number(transportMatch[1]);
            }
        }
    }
    return undefined;
}
export function readStatusField(value) {
    if (typeof value.status === "number") {
        return value.status;
    }
    if (typeof value.statusCode === "number") {
        return value.statusCode;
    }
    return undefined;
}
