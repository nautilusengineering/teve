// Copied from vercel/eve@53cecd7e58f1, packages/eve/src/public/channels/auth.ts.
// Copyright 2026 Vercel, Inc. Apache-2.0; see src/vendor/eve/LICENSE. teve changed the import paths.
export { verifyHttpBasic, verifyJwtHmac, verifyJwtEcdsa, verifyOidc, extractBearerToken, createIpAllowList, isIpAllowed, createUnauthorizedResponse, oauthResource, withAuthChallenges, routeAuth, placeholderAuth, none, localDev, verifyVercelOidc, vercelSubject, vercelOidc, httpBasic, jwtHmac, jwtEcdsa, oidc, UnauthenticatedError, ForbiddenError, } from "../../channel/auth/definitions.js";
export { HttpError, TooManyRequestsError, } from "../../channel/http-error.js";
