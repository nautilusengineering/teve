// Copied from vercel/eve@53cecd7e58f1, packages/eve/src/shared/eve-route-path.ts.
// Copyright 2026 Vercel, Inc. Apache-2.0; see src/vendor/eve/LICENSE. teve changed the import paths.
import { EVE_ROUTE_PREFIX } from "../protocol/routes.js";
const EVE_NAMED_AGENT_MOUNT_PATTERN = /^\/eve\/[a-z0-9][a-z0-9_-]*$/;
const EVE_NAMED_AGENT_PROTOCOL_PATTERN = /^\/eve\/[a-z0-9][a-z0-9_-]*\/v1$/;
export function joinEveRoutePath(basePath, routePath) {
    const base = trimTrailingSlash(basePath);
    const route = routePath.startsWith("/") ? routePath : `/${routePath}`;
    if (route === EVE_ROUTE_PREFIX || route.startsWith(`${EVE_ROUTE_PREFIX}/`)) {
        if (base === EVE_ROUTE_PREFIX) {
            return route;
        }
        if (EVE_NAMED_AGENT_MOUNT_PATTERN.test(base)) {
            return `${base}${route.slice("/eve".length)}`;
        }
        if (EVE_NAMED_AGENT_PROTOCOL_PATTERN.test(base)) {
            return `${base}${route.slice(EVE_ROUTE_PREFIX.length)}`;
        }
    }
    return `${base}${route}`;
}
export function normalizePublicEveRoutePath(path) {
    return path.replace(/^\/eve\/[a-z0-9][a-z0-9_-]*\/v1(?=\/|$)/, EVE_ROUTE_PREFIX);
}
function trimTrailingSlash(value) {
    if (value === "/")
        return "";
    return value.endsWith("/") ? value.slice(0, -1) : value;
}
