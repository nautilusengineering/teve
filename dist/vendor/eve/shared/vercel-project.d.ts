interface VercelOidcTokenClaims {
    readonly ownerId: string | undefined;
    readonly projectId: string | undefined;
}
export declare function isVercelOidcIssuer(issuer: string | undefined): boolean;
export declare function decodeVercelOidcTokenClaims(token: string): VercelOidcTokenClaims;
export declare function resolveVercelProjectIdFromEnvironment(): string | undefined;
export {};
