// Copied from vercel/eve@53cecd7e58f1, packages/eve/src/internal/nitro/dev-client-address.ts.
// Copyright 2026 Vercel, Inc. Apache-2.0; see src/vendor/eve/LICENSE. teve changed the import paths.
import { createHash, createHmac, timingSafeEqual } from "node:crypto";
import { networkInterfaces } from "node:os";
import { DEVELOPMENT_WORKFLOW_SECRET_ENV } from "../application/dev-transport.js";
import { isLoopbackHostname } from "../../shared/network-address.js";
export const DEVELOPMENT_CLIENT_ADDRESS_HEADER = "x-eve-dev-client-address";
export const DEVELOPMENT_CLIENT_ADDRESS_SIGNATURE_HEADER = "x-eve-dev-client-address-signature";
export function stampDevelopmentClientAddress(headers, address, secret) {
    deleteHeader(headers, DEVELOPMENT_CLIENT_ADDRESS_HEADER);
    deleteHeader(headers, DEVELOPMENT_CLIENT_ADDRESS_SIGNATURE_HEADER);
    if (address === undefined ||
        address.length === 0 ||
        secret === undefined ||
        secret.length === 0) {
        return;
    }
    setHeader(headers, DEVELOPMENT_CLIENT_ADDRESS_HEADER, address);
    setHeader(headers, DEVELOPMENT_CLIENT_ADDRESS_SIGNATURE_HEADER, signClientAddress(address, secret));
}
export function readTrustedDevelopmentClientAddress(headers, secret) {
    const address = headers.get(DEVELOPMENT_CLIENT_ADDRESS_HEADER);
    const signature = headers.get(DEVELOPMENT_CLIENT_ADDRESS_SIGNATURE_HEADER);
    return address !== null &&
        signature !== null &&
        isTrustedDevelopmentClientAddress(address, signature, secret)
        ? address
        : undefined;
}
export function readTrustedDevelopmentPeer(headers) {
    const address = readTrustedDevelopmentClientAddress(headers, process.env[DEVELOPMENT_WORKFLOW_SECRET_ENV]);
    if (address === undefined)
        return undefined;
    return isLocalMachineAddress(address) ? "local" : "remote";
}
export function isLocalMachineAddress(address) {
    if (isLoopbackHostname(address))
        return true;
    const unmapped = address
        .toLowerCase()
        .replace(/^\[(.*)\]$/u, "$1")
        .replace(/^::ffff:/u, "");
    return Object.values(networkInterfaces()).some((entries) => entries?.some((entry) => entry.address.toLowerCase() === unmapped));
}
export function isTrustedDevelopmentClientAddress(address, signature, secret) {
    return (address.length > 0 &&
        signature.length > 0 &&
        secret !== undefined &&
        secret.length > 0 &&
        timingSafeEqualStrings(signature, signClientAddress(address, secret)));
}
export function timingSafeEqualStrings(a, b) {
    const digestA = createHash("sha256").update(a).digest();
    const digestB = createHash("sha256").update(b).digest();
    return timingSafeEqual(digestA, digestB);
}
function signClientAddress(address, secret) {
    return createHmac("sha256", secret).update(address).digest("base64url");
}
function deleteHeader(headers, name) {
    if (headers instanceof Headers) {
        headers.delete(name);
        return;
    }
    delete headers[name];
}
function setHeader(headers, name, value) {
    if (headers instanceof Headers) {
        headers.set(name, value);
        return;
    }
    headers[name] = value;
}
