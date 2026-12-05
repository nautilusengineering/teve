// Copied from vercel/eve@53cecd7e58f1, packages/eve/src/client/url.ts.
// Copyright 2026 Vercel, Inc. Apache-2.0; see src/vendor/eve/LICENSE. teve changed the import paths.
import { joinEveRoutePath } from "../shared/eve-route-path.js";
export function createClientUrl(baseUrl, routePath, searchParams) {
    const queryIndex = routePath.indexOf("?");
    const pathOnly = queryIndex === -1 ? routePath : routePath.slice(0, queryIndex);
    const embeddedQuery = queryIndex === -1 ? "" : routePath.slice(queryIndex + 1);
    const normalizedRoute = pathOnly.startsWith("/") ? pathOnly : `/${pathOnly}`;
    if (isAbsoluteUrl(baseUrl)) {
        const url = new URL(baseUrl);
        const basePath = trimTrailingSlash(url.pathname);
        url.pathname = joinEveRoutePath(basePath, normalizedRoute);
        mergeEmbeddedQuery(url.searchParams, embeddedQuery);
        mergeSearchParams(url.searchParams, searchParams);
        url.hash = "";
        return url.toString();
    }
    const url = new URL(baseUrl, "http://eve.local");
    const basePath = trimTrailingSlash(url.pathname);
    mergeEmbeddedQuery(url.searchParams, embeddedQuery);
    mergeSearchParams(url.searchParams, searchParams);
    return `${joinEveRoutePath(basePath, normalizedRoute)}${formatSearch(url.searchParams)}`;
}
function mergeEmbeddedQuery(target, embeddedQuery) {
    if (embeddedQuery.length === 0)
        return;
    for (const [name, value] of new URLSearchParams(embeddedQuery)) {
        target.append(name, value);
    }
}
function isAbsoluteUrl(value) {
    return /^[a-z][a-z\d+\-.]*:/i.test(value);
}
function trimTrailingSlash(value) {
    if (value === "/")
        return "";
    return value.endsWith("/") ? value.slice(0, -1) : value;
}
function mergeSearchParams(target, searchParams) {
    if (searchParams === undefined)
        return;
    for (const [name, value] of Object.entries(searchParams)) {
        target.set(name, value);
    }
}
function formatSearch(searchParams) {
    const value = searchParams.toString();
    return value.length === 0 ? "" : `?${value}`;
}
