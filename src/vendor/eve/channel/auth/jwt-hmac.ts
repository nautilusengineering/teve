// Copied from vercel/eve@53cecd7e58f1, packages/eve/src/channel/auth/jwt-hmac.ts.
// Copyright 2026 Vercel, Inc. Apache-2.0; see src/vendor/eve/LICENSE. teve changed the import paths.
import { createSecretKey } from "node:crypto";

import { jwtVerify } from "jose";

import {
  areTokenClaimMatchersSatisfied,
  createJwtAuthenticatedCallerPrincipal,
} from "./token-claims.js";
import type {
  ResolvedJwtHmacAuthStrategy,
  RouteStrategyAuthenticationResult,
} from "./types.js";

export async function authenticateJwtHmacStrategy(input: {
  readonly token: string;
  readonly strategy: ResolvedJwtHmacAuthStrategy;
}): Promise<RouteStrategyAuthenticationResult> {
  try {
    const verified = await jwtVerify(
      input.token,
      createSecretKey(Buffer.from(input.strategy.secret, "utf8")),
      {
        algorithms: [input.strategy.algorithm],
        audience: [...input.strategy.audiences],
        clockTolerance: input.strategy.clockSkewSeconds,
        issuer: input.strategy.issuer,
      },
    );

    if (typeof verified.payload.sub !== "string" || verified.payload.sub.length === 0) {
      return {
        kind: "not-authenticated",
      };
    }

    if (!areTokenClaimMatchersSatisfied(verified.payload, input.strategy)) {
      return {
        kind: "caller-not-allowed",
      };
    }

    return {
      kind: "authenticated",
      principal: createJwtAuthenticatedCallerPrincipal({
        authenticator: "jwt-hmac",
        payload: verified.payload,
        principalType: "service",
      }),
    };
  } catch {
    return {
      kind: "not-authenticated",
    };
  }
}
