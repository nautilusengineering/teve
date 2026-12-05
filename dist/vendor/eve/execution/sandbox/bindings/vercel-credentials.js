// Copied from vercel/eve@53cecd7e58f1, packages/eve/src/execution/sandbox/bindings/vercel-credentials.ts.
// Copyright 2026 Vercel, Inc. Apache-2.0; see src/vendor/eve/LICENSE. teve changed the import paths.
import { getVercelOidcToken } from "@vercel/oidc";
import { decodeVercelOidcTokenClaims } from "../../../shared/vercel-project.js";
import { withPackageUserAgent } from "../../../../../sandbox/shims/environment.js";
export function getVercelSandboxFetch(createOptions) {
    const fetchOverride = Reflect.get(createOptions, "fetch");
    return withPackageUserAgent(typeof fetchOverride === "function" ? fetchOverride : undefined);
}
export async function getVercelSandboxCredentials(createOptions) {
    const teamId = readNonEmptyString(createOptions, "teamId") ??
        readNonEmptyEnvironmentVariable("VERCEL_TEAM_ID") ??
        readNonEmptyEnvironmentVariable("VERCEL_ORG_ID");
    const projectId = readNonEmptyString(createOptions, "projectId") ??
        readNonEmptyEnvironmentVariable("VERCEL_PROJECT_ID");
    const withIds = (token) => token && teamId && projectId ? { projectId, teamId, token } : undefined;
    const explicit = withIds(readNonEmptyString(createOptions, "token"));
    if (explicit) {
        return explicit;
    }
    const accessToken = withIds(readNonEmptyEnvironmentVariable("VERCEL_TOKEN"));
    if (accessToken && !readNonEmptyEnvironmentVariable("VERCEL_OIDC_TOKEN")) {
        return accessToken;
    }
    try {
        const oidcToken = await getVercelOidcToken({
            project: projectId,
            team: teamId,
            expirationBufferMs: 5 * 60_000,
        });
        return withIds(oidcToken) ?? getVercelSandboxCredentialsFromOidcToken(oidcToken);
    }
    catch (error) {
        if (accessToken) {
            return accessToken;
        }
        throw error;
    }
}
export async function resolveVercelSandboxCredentials(createOptions) {
    try {
        return await getVercelSandboxCredentials(createOptions);
    }
    catch {
        return {};
    }
}
function readNonEmptyString(object, key) {
    const value = Reflect.get(object, key);
    return typeof value === "string" && value.trim().length > 0 ? value.trim() : undefined;
}
function readNonEmptyEnvironmentVariable(key) {
    const value = process.env[key];
    return typeof value === "string" && value.trim().length > 0 ? value.trim() : undefined;
}
function getVercelSandboxCredentialsFromOidcToken(token) {
    const claims = decodeVercelOidcTokenClaims(token);
    if (claims.ownerId === undefined || claims.projectId === undefined) {
        throw new Error("Invalid Vercel OIDC token: missing owner_id or project_id.");
    }
    return { projectId: claims.projectId, teamId: claims.ownerId, token };
}
