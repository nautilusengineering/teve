// Copied from vercel/eve@53cecd7e58f1, packages/eve/src/execution/sandbox/bindings/vercel-errors.ts.
// Copyright 2026 Vercel, Inc. Apache-2.0; see src/vendor/eve/LICENSE. teve changed the import paths.
import { isObject } from "../../../shared/guards.js";
export function isVercelSnapshotUnavailableError(error) {
    return errorChainContainsStatus(error, 410);
}
export function isVercelSnapshotNotFoundError(error) {
    for (const candidate of walkErrorChain(error)) {
        if (readErrorStatus(candidate) !== 410 || !isObject(candidate))
            continue;
        const body = isObject(candidate.json) && isObject(candidate.json.error) ? candidate.json.error : undefined;
        if (body?.code === "snapshot_not_found")
            return true;
    }
    return false;
}
export function isVercelSandboxNameConflictError(error) {
    for (const candidate of walkErrorChain(error)) {
        const status = readErrorStatus(candidate);
        if (status === 409)
            return true;
        if (status === 400 &&
            /\bsandbox with the name\b.*\balready exists\b/is.test(readErrorText(candidate))) {
            return true;
        }
    }
    return false;
}
function readErrorText(value) {
    if (!isObject(value))
        return "";
    const parts = [];
    if (typeof value.message === "string")
        parts.push(value.message);
    if (typeof value.text === "string")
        parts.push(value.text);
    const body = isObject(value.json) && isObject(value.json.error) ? value.json.error : undefined;
    if (body !== undefined && typeof body.message === "string")
        parts.push(body.message);
    return parts.join("\n");
}
export function isVercelSandboxMissingError(error) {
    return errorChainContainsStatus(error, 404);
}
function errorChainContainsStatus(error, expectedStatus) {
    for (const candidate of walkErrorChain(error)) {
        if (readErrorStatus(candidate) === expectedStatus)
            return true;
    }
    return false;
}
function readErrorStatus(value) {
    if (!isObject(value))
        return undefined;
    if (typeof value.status === "number")
        return value.status;
    if (typeof value.statusCode === "number")
        return value.statusCode;
    return isObject(value.response) && typeof value.response.status === "number"
        ? value.response.status
        : undefined;
}
function* walkErrorChain(error) {
    let current = error;
    const seen = new Set();
    while (current !== undefined && current !== null && !seen.has(current)) {
        seen.add(current);
        yield current;
        current = isObject(current) ? current.cause : undefined;
    }
}
