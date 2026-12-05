// Copied from vercel/eve@53cecd7e58f1, packages/eve/src/shared/guards.ts.
// Copyright 2026 Vercel, Inc. Apache-2.0; see src/vendor/eve/LICENSE. teve changed the import paths.
export function isObject(value) {
    return typeof value === "object" && value !== null && !Array.isArray(value);
}
export function isNonEmptyString(value) {
    return typeof value === "string" && value.length > 0;
}
export function readNonEmptyString(value) {
    return isNonEmptyString(value) ? value : undefined;
}
export function isThenable(value) {
    return isObject(value) && typeof value.then === "function";
}
export function isErrnoCode(error, code) {
    return error instanceof Error && "code" in error && error.code === code;
}
export function isPlainRecord(value) {
    if (!isObject(value)) {
        return false;
    }
    const prototype = Object.getPrototypeOf(value);
    return prototype === Object.prototype || prototype === null;
}
