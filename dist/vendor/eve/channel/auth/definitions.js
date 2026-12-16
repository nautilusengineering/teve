// Copied from vercel/eve@c01bd20f4cd7, packages/eve/src/channel/auth/definitions.ts.
// Copyright 2026 Vercel, Inc. Apache-2.0; see src/vendor/eve/LICENSE. teve changed the import paths.
import { decodeJwt } from "jose";
import { ANONYMOUS_SESSION_AUTH_CONTEXT } from "../../shared/principal-identity.js";
import { isEveDevEnvironment, isLocalDevelopmentServer, } from "../../../../sandbox/shims/environment.js";
import { isLocalMachineAddress, readTrustedDevelopmentPeer, } from "../../internal/http/dev-client-address.js";
import { createLogger } from "../../../../sandbox/shims/logging.js";
import { authenticateHttpBasicStrategy, isHttpBasicStrategyConfigured, } from "./http-basic.js";
import { authenticateJwtEcdsaStrategy } from "./jwt-ecdsa.js";
import { authenticateJwtHmacStrategy } from "./jwt-hmac.js";
import { authenticateOidcStrategy } from "./oidc.js";
import { resolveVercelOidcCurrentProject } from "./vercel-oidc-project.js";
import { createRuntimeSessionAuthContext, } from "./types.js";
import { isVercelOidcIssuer } from "../../shared/vercel-project.js";
import { createRuntimeIpAllowList, isRuntimeIpAllowed, } from "../ip-allow-list.js";
import { HttpError } from "../http-error.js";
import { isLoopbackHostname } from "../../shared/network-address.js";
const vercelOidcLog = createLogger("auth.vercel-oidc");
const httpBasicLog = createLogger("auth.http-basic");
/**
 * Verifies an HTTP Basic credential against the supplied username and
 * password. Returns `{ ok: true, sessionAuth }` on success or `{ ok: false }`
 * on a missing or mismatched credential or invalid configuration. Both values
 * must be strings with non-whitespace content and are compared with constant-time
 * hash equality after Unicode NFC normalization, matching the
 * `charset="UTF-8"` challenge advertised by {@link httpBasic}.
 */
export function verifyHttpBasic(authorizationHeader, credentials) {
    if (authorizationHeader === null || credentials === null || credentials === undefined) {
        return { ok: false };
    }
    const result = authenticateHttpBasicStrategy({
        authorization: authorizationHeader,
        strategy: {
            kind: "http-basic",
            password: credentials.password,
            username: credentials.username,
        },
    });
    if (result.kind !== "authenticated") {
        return { ok: false };
    }
    return {
        ok: true,
        sessionAuth: createRuntimeSessionAuthContext(result.principal),
    };
}
/**
 * Verifies a bearer JWT signed with an HMAC secret. Pass the token without
 * the `Bearer ` prefix (see {@link extractBearerToken}). Returns
 * `{ ok: true, sessionAuth }` on success or `{ ok: false }` when verification
 * fails or the token's claims don't match the supplied matchers.
 */
export async function verifyJwtHmac(token, config) {
    if (token === null || token.length === 0) {
        return { ok: false };
    }
    const strategy = {
        algorithm: config.algorithm,
        audiences: [...config.audiences],
        clockSkewSeconds: config.clockSkewSeconds ?? 30,
        issuer: config.issuer,
        kind: "jwt-hmac",
        secret: config.secret,
        claims: config.claims,
        subjects: config.subjects,
    };
    const result = await authenticateJwtHmacStrategy({ strategy, token });
    if (result.kind !== "authenticated") {
        return { ok: false };
    }
    return {
        ok: true,
        sessionAuth: createRuntimeSessionAuthContext(result.principal),
    };
}
/**
 * Verifies a bearer JWT signed with an ECDSA private key against the supplied
 * PEM public key. Pass the token without the `Bearer ` prefix (see
 * {@link extractBearerToken}). Returns `{ ok: true, sessionAuth }` on success
 * or `{ ok: false }` when verification fails or the token's claims do not
 * match the configured `subjects`/`claims`.
 */
export async function verifyJwtEcdsa(token, config) {
    if (token === null || token.length === 0) {
        return { ok: false };
    }
    const strategy = {
        algorithm: config.algorithm,
        audiences: [...config.audiences],
        clockSkewSeconds: config.clockSkewSeconds ?? 30,
        issuer: config.issuer,
        kind: "jwt-ecdsa",
        publicKey: config.publicKey,
        claims: config.claims,
        subjects: config.subjects,
    };
    const result = await authenticateJwtEcdsaStrategy({ strategy, token });
    if (result.kind !== "authenticated") {
        return { ok: false };
    }
    return {
        ok: true,
        sessionAuth: createRuntimeSessionAuthContext(result.principal),
    };
}
/**
 * Verifies a bearer OIDC token against an issuer's discovery URL. Pass the
 * token without the `Bearer ` prefix (see {@link extractBearerToken}). The
 * token must satisfy the configured `subjects`/`claims` matchers; on success
 * the principal is tagged `principalType: "service"`. Unlike
 * {@link verifyVercelOidc}, this never grants the Vercel current-project
 * bypass. Returns `{ ok: false }` on failed verification or matchers.
 */
export async function verifyOidc(token, config) {
    const result = await runOidcVerification(token, {
        ...config,
        acceptCurrentVercelProject: false,
        currentVercelProject: undefined,
    });
    return result.kind === "authenticated"
        ? { ok: true, sessionAuth: createRuntimeSessionAuthContext(result.principal) }
        : { ok: false };
}
async function runOidcVerification(token, config) {
    if (token === null || token.length === 0) {
        return { kind: "not-authenticated" };
    }
    const baseStrategy = {
        acceptCurrentVercelProject: config.acceptCurrentVercelProject,
        audiences: [...config.audiences],
        clockSkewSeconds: config.clockSkewSeconds ?? 30,
        discoveryUrl: config.discoveryUrl ?? `${config.issuer.replace(/\/$/, "")}/.well-known/openid-configuration`,
        issuer: config.issuer,
        kind: "oidc",
        claims: config.claims,
        subjects: config.subjects,
    };
    const strategy = config.currentVercelProject === undefined
        ? baseStrategy
        : { ...baseStrategy, currentVercelProject: config.currentVercelProject };
    return await authenticateOidcStrategy({ strategy, token });
}
/**
 * Extracts the bearer token from an `Authorization: Bearer <token>` header.
 * Returns `null` if the header is missing, the scheme isn't `Bearer`, or the
 * value after `Bearer ` is empty.
 */
export function extractBearerToken(authorizationHeader) {
    if (authorizationHeader === null) {
        return null;
    }
    const match = /^Bearer\s+(.+)$/i.exec(authorizationHeader);
    const value = match?.[1]?.trim();
    return value === undefined || value.length === 0 ? null : value;
}
/**
 * Parses exact IP addresses or CIDR blocks into a reusable
 * {@link IpAllowList}. Entries are trimmed; throws on an empty entry, a `*`
 * wildcard (use exact IP/CIDR syntax), or an invalid address or CIDR prefix.
 */
export function createIpAllowList(entries) {
    return createRuntimeIpAllowList(entries);
}
/**
 * Returns whether `ip` is permitted by `allowList`. `null` always returns
 * `false`. Adapters that need to allow unknown IPs should not call this.
 */
export function isIpAllowed(ip, allowList) {
    if (ip === null) {
        return false;
    }
    return isRuntimeIpAllowed(ip, allowList);
}
/**
 * Builds a JSON failure response shaped like the framework's other auth
 * failures: `cache-control: no-store`, one `www-authenticate` header per
 * challenge, and a `{ ok: false, code, error }` body.
 */
export function createUnauthorizedResponse(opts = {}) {
    const { status, ...rest } = opts;
    return (status === 403 ? new ForbiddenError(rest) : new UnauthenticatedError(rest)).response;
}
function challengeHeaders(challenges = []) {
    const headers = new Headers();
    for (const challenge of challenges) {
        headers.append("www-authenticate", formatChallenge(challenge));
    }
    return headers;
}
function formatChallenge(challenge) {
    if (challenge.parameters === undefined || Object.keys(challenge.parameters).length === 0) {
        return challenge.scheme;
    }
    const renderedParameters = Object.entries(challenge.parameters)
        .map(([key, value]) => `${key}="${escapeAuthChallengeParameter(value)}"`)
        .join(", ");
    return `${challenge.scheme} ${renderedParameters}`;
}
/** @internal */
export function escapeAuthChallengeParameter(value) {
    return value.replaceAll("\\", "\\\\").replaceAll('"', '\\"');
}
function isValidOAuthIdentifierUrl(value) {
    try {
        const url = new URL(value);
        const secureTransport = url.protocol === "https:" || (url.protocol === "http:" && isLoopbackHostname(url.hostname));
        return (secureTransport &&
            url.username.length === 0 &&
            url.password.length === 0 &&
            url.search.length === 0 &&
            url.hash.length === 0);
    }
    catch {
        return false;
    }
}
function isValidMetadataPath(value) {
    if (!value.startsWith("/") || value.startsWith("//"))
        return false;
    const url = new URL(value, "https://eve.invalid");
    return url.origin === "https://eve.invalid" && url.search.length === 0 && url.hash.length === 0;
}
/**
 * {@link HttpError} that rejects a route with a structured 401 response and its
 * `www-authenticate` challenges.
 */
export class UnauthenticatedError extends HttpError {
    static errorName = "UnauthenticatedError";
    constructor(opts = {}) {
        super(401, {
            code: opts.code ?? "unauthorized",
            message: opts.message ?? "Authorization is required for this route.",
            headers: challengeHeaders(opts.challenges),
        });
    }
}
/**
 * {@link HttpError} that rejects a route with a structured 403 response and its
 * `www-authenticate` challenges.
 */
export class ForbiddenError extends HttpError {
    static errorName = "ForbiddenError";
    constructor(opts = {}) {
        super(403, {
            code: opts.code ?? "forbidden",
            message: opts.message ?? "Forbidden.",
            headers: challengeHeaders(opts.challenges),
        });
    }
}
const OAUTH_RESOURCE_SYMBOL = Symbol.for("eve.channels.auth.oauthResource");
/**
 * Adds OAuth protected-resource metadata to an existing inbound auth policy.
 *
 * The returned value remains an {@link AuthFn}: it preserves the ordered auth
 * walk and can be used by any channel. A protocol-aware channel such as
 * `mcpChannel` may additionally publish the metadata and discovery challenge.
 */
export function oauthResource(auth, options) {
    const authorizationServers = options.issuer !== undefined ? [options.issuer] : options.authorizationServers;
    if (authorizationServers.length === 0 ||
        authorizationServers.some((value) => !isValidOAuthIdentifierUrl(value))) {
        throw new Error("oauthResource requires at least one HTTPS authorization server URL (HTTP is allowed only on loopback).");
    }
    if (options.resource !== undefined && !isValidOAuthIdentifierUrl(options.resource)) {
        throw new Error("oauthResource resource must be an HTTPS URL without credentials, query, or fragment (HTTP is allowed only on loopback).");
    }
    if (options.metadataPath !== undefined && !isValidMetadataPath(options.metadataPath)) {
        throw new Error("oauthResource metadataPath must be an absolute path without a host, query, or fragment.");
    }
    const list = Array.isArray(auth)
        ? auth
        : [auth];
    const composed = async (request) => {
        for (const fn of list) {
            const result = await fn(request);
            if (result)
                return result;
        }
        return null;
    };
    const declaredChallenges = collectDeclaredChallenges(list);
    const wrapped = withAuthChallenges(composed, declaredChallenges.length > 0 ? declaredChallenges : [{ scheme: "Bearer" }]);
    Object.defineProperty(wrapped, OAUTH_RESOURCE_SYMBOL, {
        enumerable: false,
        value: options,
    });
    return wrapped;
}
/** @internal */
export function readOAuthResourceOptions(auth) {
    if (Array.isArray(auth))
        return undefined;
    return auth[OAUTH_RESOURCE_SYMBOL];
}
const AUTH_CHALLENGES_SYMBOL = Symbol.for("eve.channels.auth.challenges");
/**
 * Attaches declared `www-authenticate` challenges to an {@link AuthFn}
 * without changing its call signature or behavior. {@link routeAuth} reads
 * the declared challenges back when every entry in the walk skips, so the
 * resulting 401 advertises the scheme(s) the configured strategies actually
 * accept (e.g. `Basic` for {@link httpBasic}) instead of a fixed default.
 *
 * Built-in strategies (`httpBasic`, `jwtHmac`, `jwtEcdsa`, `oidc`,
 * `vercelOidc`) already declare their challenge. Use this directly when
 * authoring a custom `AuthFn`:
 *
 * ```ts
 * const apiKey = withAuthChallenges(
 *   (request) => (isValidApiKey(request) ? sessionAuth : null),
 *   [{ scheme: "Bearer" }],
 * );
 * ```
 */
export function withAuthChallenges(fn, challenges) {
    const wrapped = (event) => fn(event);
    Object.defineProperty(wrapped, AUTH_CHALLENGES_SYMBOL, {
        value: challenges,
    });
    return wrapped;
}
function getDeclaredChallenges(fn) {
    return fn[AUTH_CHALLENGES_SYMBOL];
}
function collectDeclaredChallenges(list) {
    const seenRendered = new Set();
    const challenges = [];
    for (const fn of list) {
        for (const challenge of getDeclaredChallenges(fn) ?? []) {
            const rendered = formatChallenge(challenge);
            if (seenRendered.has(rendered))
                continue;
            seenRendered.add(rendered);
            challenges.push(challenge);
        }
    }
    return challenges;
}
/**
 * Walks an `AuthFn` (or array) in order against `request`. The first entry
 * returning a {@link SessionAuthContext} wins; entries returning `null` or
 * `undefined` are skipped. If the walk exhausts without a winner (including
 * the empty-array case), returns a 401 {@link createUnauthorizedResponse}
 * whose `www-authenticate` challenges are collected from the entries'
 * declared schemes (see {@link withAuthChallenges}), falling back to
 * `Bearer` when none declared any. An entry that throws an {@link HttpError}
 * ends the walk with that error's response; other errors propagate.
 *
 * Channel factories that share this resolution policy (e.g. `eveChannel`, or
 * a custom `defineChannel` route handler) should call `routeAuth` rather than
 * re-implement the walk.
 */
export async function routeAuth(request, auth) {
    const list = Array.isArray(auth)
        ? auth
        : [auth];
    try {
        for (const fn of list) {
            const result = await fn(request);
            if (result)
                return result;
        }
    }
    catch (error) {
        if (HttpError.is(error))
            return error.response;
        throw error;
    }
    const declaredChallenges = collectDeclaredChallenges(list);
    const challenges = declaredChallenges.length > 0
        ? addInvalidBearerTokenError(request, declaredChallenges)
        : [{ scheme: "Bearer" }];
    return createUnauthorizedResponse({
        challenges,
    });
}
function addInvalidBearerTokenError(request, challenges) {
    const authorization = request.headers.get("authorization");
    if (authorization === null || !/^Bearer(?:\s|$)/i.test(authorization.trim())) {
        return challenges;
    }
    if (!challenges.some((challenge) => challenge.scheme === "Bearer")) {
        return challenges;
    }
    return challenges.map((challenge) => challenge.scheme !== "Bearer" || challenge.parameters?.error !== undefined
        ? challenge
        : {
            ...challenge,
            parameters: {
                ...challenge.parameters,
                error: "invalid_token",
            },
        });
}
/**
 * Returns an {@link AuthFn} for scaffolded apps that makes unfinished
 * production auth fail as an intentional 401 rather than an internal route
 * error. Replace it before serving real users:
 *
 * ```ts
 * eveChannel({ auth: [vercelOidc(), localDev(), placeholderAuth()] });
 * ```
 *
 * Outside production it returns `null`, so the auth walk keeps the same local
 * development behavior as any other skipped entry.
 */
export function placeholderAuth() {
    return () => {
        if (process.env.VERCEL_ENV !== "production") {
            return null;
        }
        throw new UnauthenticatedError({
            code: "eve_production_auth_not_configured",
            message: "Production auth is not configured. Replace placeholderAuth() in agent/channels/eve.ts with your app's auth provider.",
        });
    };
}
/**
 * Returns an {@link AuthFn} that accepts any request anonymously, producing
 * a synthetic principal with `principalType: "anonymous"`. Use it as the
 * final entry in an `auth` array to opt routes into unauthenticated access:
 *
 * ```ts
 * eveChannel({ auth: [none()] }); // every request accepted anonymously
 * ```
 *
 * The returned `SessionAuthContext` halts the {@link routeAuth} walk, so
 * `none()` terminates whatever array it appears in. It ignores its event
 * argument, so `TEvent` is inferred from the surrounding array (defaulting
 * to `unknown`) and composes with `AuthFn<Request>` entries without a type
 * argument.
 */
export function none() {
    return () => ANONYMOUS_SESSION_AUTH_CONTEXT;
}
/** @internal */
export function declaredAuthChallenges(auth) {
    return collectDeclaredChallenges(Array.isArray(auth) ? auth : [auth]);
}
const LOCAL_DEV_AUTH_SYMBOL = Symbol.for("eve.channels.auth.localDev");
/**
 * Returns an {@link AuthFn} that authenticates a synthetic `local-dev`
 * principal while the process is a local development server, and returns
 * `null` everywhere else so the {@link routeAuth} walk falls through to the
 * next entry.
 *
 * A process counts as a local development server when it is `eve dev`
 * (`EVE_DEV=1`) or `vercel dev` (`VERCEL=1` with `VERCEL_ENV=development`).
 * This is a property of the deployment, never of the inbound request, so no
 * request header (for example `Host`) can flip the decision. A production
 * deployment (`eve start`, a Vercel deployment, or any container host) sets
 * neither flag, so `localDev()` authenticates nothing there. Layer a real
 * authenticator on those hosts.
 *
 * On a development server, `localDev()` also refuses requests a browser sent
 * on behalf of another site: a request addressed to a host that is neither
 * loopback nor one of this machine's addresses, or one whose `Origin` is not. Browsers set both themselves and
 * send `Origin` on every cross-origin request that can change state, so a web
 * page cannot use the developer's browser to reach the local agent, including
 * through DNS rebinding. Frontends on any loopback host and port, or on this
 * machine's own address, still authenticate.
 *
 * On `eve dev`, `localDev()` also refuses callers whose connection comes from
 * another machine, including LAN clients of `--host 0.0.0.0` or of an eve
 * framework integration's dev proxy. Another same-machine tunnel or reverse
 * proxy still forwards its callers as `local-dev`, so expose a development
 * server that way only behind an authenticator that runs before `localDev()`.
 */
export function localDev() {
    const authenticate = (request) => isLocalDevelopmentServer() && !isCrossSiteBrowserRequest(request) && !isFromRemotePeer(request)
        ? LOCAL_DEV_SESSION_AUTH_CONTEXT
        : null;
    Object.defineProperty(authenticate, LOCAL_DEV_AUTH_SYMBOL, { value: true });
    return authenticate;
}
/** @internal */
export function isLocalDevAuth(fn) {
    return (fn[LOCAL_DEV_AUTH_SYMBOL] === true);
}
function isCrossSiteBrowserRequest(request) {
    if (!isLocalMachineAddress(new URL(request.url).hostname))
        return true;
    const origin = request.headers.get("origin");
    if (origin === null)
        return false;
    const hostname = URL.parse(origin)?.hostname;
    return hostname === undefined || !isLocalMachineAddress(hostname);
}
function isFromRemotePeer(request) {
    return readTrustedDevelopmentPeer(request.headers) === "remote";
}
const LOCAL_DEV_SESSION_AUTH_CONTEXT = {
    attributes: {},
    authenticator: "local-dev",
    principalId: "local-dev",
    principalType: "local-dev",
};
const VERCEL_OIDC_AUDIENCE_PREFIX = "https://vercel.com/";
/**
 * Verifies a bearer JWT minted by Vercel OIDC.
 *
 * Acceptance rule:
 *
 * - Current-project tokens that reach the service/runtime path are accepted
 *   regardless of `subjects`, so the deployment's own runtime callers
 *   (subagent, internal fetches) authenticate without being enumerated.
 * - Tokens with an `external_sub` claim authenticate as
 *   `principalType: "user"` when they match the configured current project
 *   and environment. `external_sub`
 *   becomes the eve subject, `external_iss` or `connector_id` the eve issuer
 *   when present, and string-valued OIDC profile claims (`name`, `picture`,
 *   `email`) are exposed as auth attributes.
 * - Development tokens with a `user_id` claim authenticate as
 *   `principalType: "user"` only when both the token and configured current
 *   project environment are `development`. Other same-project target
 *   environments may use one as a `"service"` principal.
 * - Tokens from other Vercel projects are accepted **only** when their `sub`
 *   matches one of {@link VerifyVercelOidcOptions.subjects}.
 *
 * Tokens without a `user_id` claim are accepted for the current project in
 * production, preview, and development. They are tagged `"runtime"` when the
 * token's `environment` matches the current deployment, otherwise `"service"`.
 */
export async function verifyVercelOidc(token, opts = {}) {
    if (token === null || token.length === 0) {
        return { ok: false };
    }
    const claims = decodeUnverifiedJwtClaims(token);
    if (claims === null) {
        vercelOidcLog.debug("Rejected token that failed to decode as a JWT.");
        return { ok: false };
    }
    if (!isVercelOidcIssuer(claims.issuer)) {
        vercelOidcLog.debug("Rejected token whose issuer is not a Vercel OIDC issuer.", {
            issuer: claims.issuer,
        });
        return { ok: false };
    }
    if (claims.audiences.length === 0) {
        vercelOidcLog.debug("Rejected token with no audience claim.", { issuer: claims.issuer });
        return { ok: false };
    }
    if (!claims.audiences.some((audience) => audience.startsWith(VERCEL_OIDC_AUDIENCE_PREFIX))) {
        vercelOidcLog.debug("Rejected token whose audience is not a Vercel audience.", {
            audiences: claims.audiences,
            issuer: claims.issuer,
        });
        return { ok: false };
    }
    const currentVercelProject = resolveCurrentVercelProject(opts);
    const result = await runOidcVerification(token, {
        acceptCurrentVercelProject: true,
        audiences: claims.audiences,
        currentVercelProject,
        issuer: claims.issuer,
        subjects: opts.subjects ?? [],
    });
    if (result.kind === "authenticated") {
        vercelOidcLog.debug("Accepted Vercel OIDC token.", {
            issuer: claims.issuer,
            principalType: result.principal.principalType,
            subject: result.principal.subject,
        });
        return { ok: true, sessionAuth: createRuntimeSessionAuthContext(result.principal) };
    }
    vercelOidcLog.debug("Rejected Vercel OIDC token after verification.", {
        audiences: claims.audiences,
        issuer: claims.issuer,
        reason: result.kind,
        subjectsConfigured: (opts.subjects ?? []).length > 0,
        detail: result.kind === "misconfigured" ? result.message : undefined,
    });
    return { ok: false };
}
function resolveCurrentVercelProject(opts) {
    if (opts.currentVercelProject !== undefined)
        return opts.currentVercelProject;
    const projectId = process.env.VERCEL_PROJECT_ID?.trim();
    if (projectId === undefined || projectId.length === 0)
        return undefined;
    const environment = process.env.VERCEL_TARGET_ENV?.trim() || process.env.VERCEL_ENV?.trim();
    return environment === undefined || environment.length === 0
        ? { projectId }
        : { environment, projectId };
}
/**
 * Builds a Vercel OIDC `sub` matcher pattern from a typed input.
 *
 * Vercel-issued tokens carry a `sub` of the form
 * `owner:[TEAM_SLUG]:project:[PROJECT_NAME]:environment:[ENVIRONMENT]`.
 * Hand-writing it invites two foot-guns: a misspelled slug (silently
 * rejecting all callers) and over-broad wildcards (silently accepting
 * unrelated callers). This helper rejects malformed inputs at construction
 * time and forces an explicit `environment`.
 *
 * Use it inside {@link VerifyVercelOidcOptions.subjects} to layer
 * additional Vercel-project callers on top of the current-project bypass:
 *
 * ```ts
 * vercelOidc({
 *   subjects: [vercelSubject({ teamSlug: "partner", projectName: "data" })],
 * });
 * ```
 *
 * The `sub` claim flips when a team or project name changes, so any policy
 * built on this helper must update with it; the stable team/project IDs are
 * not exposed in `sub`. See Vercel's OIDC reference for the token anatomy.
 */
export function vercelSubject(input) {
    assertVercelSubjectSegment("teamSlug", input.teamSlug);
    assertVercelSubjectSegment("projectName", input.projectName);
    const environment = input.environment ?? "production";
    if (environment !== "production" &&
        environment !== "preview" &&
        environment !== "development" &&
        environment !== "*") {
        throw new Error(`vercelSubject: invalid environment ${JSON.stringify(environment)}; expected "production", "preview", "development", or "*".`);
    }
    return `owner:${input.teamSlug}:project:${input.projectName}:environment:${environment}`;
}
function assertVercelSubjectSegment(field, value) {
    if (value.length === 0) {
        throw new Error(`vercelSubject: ${field} must be a non-empty string.`);
    }
    if (value.includes("*") || value.includes(":")) {
        throw new Error(`vercelSubject: ${field} ${JSON.stringify(value)} may not contain ${value.includes(":") ? "':'" : "'*'"}. Hand-write the subject string when wildcards are intentional.`);
    }
}
/**
 * Returns an HTTP route auth callback backed by Vercel OIDC. See
 * {@link verifyVercelOidc} for the always-on current-project bypass and how
 * `subjects` extends acceptance to other Vercel projects. Declares a
 * `Bearer` {@link withAuthChallenges} challenge for {@link routeAuth}'s 401.
 */
export function vercelOidc(opts = {}) {
    if (opts.subjects?.some((entry) => typeof entry !== "string")) {
        throw new TypeError('vercelOidc: every subjects entry must be a string. For entries such as { subject, allowToolStubs: true }, use eveVercelOidc from "eve/channels/eve".');
    }
    return withAuthChallenges(async (request) => {
        const token = extractBearerToken(request.headers.get("authorization"));
        const currentVercelProject = opts.currentVercelProject ??
            (token !== null && isLocalDevelopmentVercelOidc()
                ? await resolveVercelOidcCurrentProject(request)
                : undefined);
        const result = await verifyVercelOidc(token, currentVercelProject === undefined ? opts : { ...opts, currentVercelProject });
        if (!result.ok)
            return null;
        return result.sessionAuth;
    }, [{ scheme: "Bearer" }]);
}
function isLocalDevelopmentVercelOidc() {
    if (process.env.VERCEL_ENV === "development")
        return true;
    if (process.env.VERCEL_ENV === "preview" || process.env.VERCEL_ENV === "production") {
        return false;
    }
    return isEveDevEnvironment();
}
/**
 * Returns an {@link AuthFn} that verifies HTTP Basic credentials via
 * {@link verifyHttpBasic}. Declares a `Basic` {@link withAuthChallenges}
 * challenge so a {@link routeAuth} 401 advertises `WWW-Authenticate: Basic`
 * (with `realm` first, when given, then `charset="UTF-8"`) instead of the
 * `Bearer` fallback.
 */
export function httpBasic(credentials, options) {
    const parameters = {
        realm: options?.realm ?? "eve",
        charset: "UTF-8",
    };
    let reportedMisconfiguration = false;
    return withAuthChallenges((request) => {
        if (!isHttpBasicStrategyConfigured(credentials)) {
            if (!reportedMisconfiguration) {
                reportedMisconfiguration = true;
                httpBasicLog.error("httpBasic is misconfigured: set both username and password to strings with non-whitespace content. HTTP Basic authentication is disabled until both are configured.");
            }
            return null;
        }
        const result = verifyHttpBasic(request.headers.get("authorization"), credentials);
        return result.ok ? result.sessionAuth : null;
    }, [
        {
            parameters,
            scheme: "Basic",
        },
    ]);
}
/**
 * Returns an {@link AuthFn} that verifies an HMAC-signed bearer JWT via
 * {@link verifyJwtHmac}. Declares a `Bearer` {@link withAuthChallenges}
 * challenge for {@link routeAuth}'s 401.
 */
export function jwtHmac(config) {
    return withAuthChallenges(async (request) => {
        const token = extractBearerToken(request.headers.get("authorization"));
        const result = await verifyJwtHmac(token, config);
        return result.ok ? result.sessionAuth : null;
    }, [{ scheme: "Bearer" }]);
}
/**
 * Returns an {@link AuthFn} that verifies an ECDSA-signed bearer JWT via
 * {@link verifyJwtEcdsa}. Declares a `Bearer` {@link withAuthChallenges}
 * challenge for {@link routeAuth}'s 401.
 */
export function jwtEcdsa(config) {
    return withAuthChallenges(async (request) => {
        const token = extractBearerToken(request.headers.get("authorization"));
        const result = await verifyJwtEcdsa(token, config);
        return result.ok ? result.sessionAuth : null;
    }, [{ scheme: "Bearer" }]);
}
/**
 * Returns an {@link AuthFn} that verifies an OIDC bearer token on the inbound
 * request via {@link verifyOidc}. Use {@link vercelOidc} instead for
 * Vercel-issued tokens: it preconfigures the issuer, audience, and runtime
 * principal flag. Declares a `Bearer` {@link withAuthChallenges} challenge
 * for {@link routeAuth}'s 401.
 */
export function oidc(config) {
    return withAuthChallenges(async (request) => {
        const token = extractBearerToken(request.headers.get("authorization"));
        const result = await verifyOidc(token, config);
        return result.ok ? result.sessionAuth : null;
    }, [{ scheme: "Bearer" }]);
}
function decodeUnverifiedJwtClaims(token) {
    let payload;
    try {
        payload = decodeJwt(token);
    }
    catch {
        return null;
    }
    if (typeof payload.iss !== "string" || payload.iss.length === 0) {
        return null;
    }
    const audiences = typeof payload.aud === "string"
        ? [payload.aud]
        : Array.isArray(payload.aud)
            ? payload.aud.filter((value) => typeof value === "string")
            : [];
    return { audiences, issuer: payload.iss };
}
