// Copied from vercel/eve@5f2d01710af1, packages/eve-git/extension/lib/connect-user-auth.ts.
// Copyright 2026 Vercel, Inc. Apache-2.0; see src/vendor/eve/LICENSE. teve changed the import paths.
import { ConnectorInstallationRequiredError, deleteTokenCacheEntry, getTokenResponse, NoValidTokenError, startAuthorization, UserAuthorizationRequiredError, } from "@vercel/connect";
import { ConnectionAuthorizationFailedError, ConnectionAuthorizationRequiredError, } from "@nautilusengineering/teve/connections";
const CONNECT = { getTokenResponse, startAuthorization, deleteTokenCacheEntry };
export function connectUserAuthorization(connector, client = CONNECT) {
    const params = (principal) => {
        if (principal.type !== "user") {
            throw new ConnectionAuthorizationFailedError("connect", {
                message: "User-scoped GitHub access requires a signed-in caller.",
                reason: "principal_required",
                retryable: false,
            });
        }
        return { subject: { type: "user", id: principal.id, issuer: principal.issuer } };
    };
    const token = async (principal, phase) => {
        try {
            const response = await client.getTokenResponse(connector, params(principal));
            return { token: response.token, expiresAt: response.expiresAt };
        }
        catch (error) {
            throw translate(error, phase);
        }
    };
    return {
        principalType: "user",
        vercelConnect: { connector },
        getToken: ({ principal }) => token(principal, "getToken"),
        async startAuthorization({ principal, callbackUrl }) {
            try {
                const response = await client.startAuthorization(connector, params(principal), {
                    callbackUrl,
                    deviceCode: true,
                });
                if (!response.url && !response.deviceCode) {
                    throw new ConnectionAuthorizationFailedError("connect", {
                        message: `Vercel Connect started an authorization for ${connector} without a sign-in URL or device code.`,
                        reason: "missing_challenge",
                        retryable: false,
                    });
                }
                const displayName = response.connector?.serviceName ?? response.connector?.name;
                return {
                    challenge: {
                        url: response.url,
                        ...(response.deviceCode ? { userCode: response.deviceCode } : null),
                        ...(response.expiresAt
                            ? { expiresAt: new Date(response.expiresAt).toISOString() }
                            : null),
                        ...(displayName ? { displayName } : null),
                    },
                };
            }
            catch (error) {
                throw translate(error, "startAuthorization");
            }
        },
        completeAuthorization: ({ principal }) => token(principal, "completeAuthorization"),
        evict({ principal }) {
            try {
                client.deleteTokenCacheEntry(connector, params(principal));
            }
            catch { }
        },
    };
}
function translate(error, phase) {
    if (error instanceof UserAuthorizationRequiredError || error instanceof NoValidTokenError) {
        if (phase === "completeAuthorization") {
            return new ConnectionAuthorizationFailedError("connect", {
                message: "The sign-in didn't finish, so you do not have access yet. Ask again for a new sign-in link and complete all steps to gain access.",
            });
        }
        return new ConnectionAuthorizationRequiredError("connect", { message: error.message });
    }
    if (error instanceof ConnectorInstallationRequiredError) {
        return new ConnectionAuthorizationFailedError("connect", {
            message: error.message,
            reason: "connector_installation_required",
            retryable: false,
        });
    }
    return error instanceof Error ? error : new Error(String(error));
}
