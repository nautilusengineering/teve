import { createHash } from "node:crypto";
import { ApplicationFailure } from "@temporalio/common";
import { callerAuth, PUBLIC_URL_ENV, startConnectionSignIn } from "../connections/runtime.js";
import { SIGN_IN_DECLINED } from "../connections/shims/eve.js";
import { taskOwner } from "../execution/tasks/table.js";
import { AuthKey, ContextContainer, setSteeredBy } from "../sandbox/shims/context.js";
import { INLINE_SIGN_IN_PREFIX, SIGN_IN_CALLBACK_BYTES, } from "../tool-auth-ref.js";
import { isConnectionAuthorizationFailedError, isConnectionAuthorizationRequiredError, } from "../vendor/eve/connections/errors.js";
import { principalKey, resolveConnectionPrincipal } from "../vendor/eve/connections/runtime/principal.js";
import { supportsInteractiveAuthorization, } from "../vendor/eve/shared/connection-types.js";
import { assertAuthKey, normalizeAuthorizationSpec, sanitizeScopeSegment } from "../vendor/eve/shared/validate-authorization.js";
const digest = (values) => createHash("sha256").update(JSON.stringify(values)).digest("hex");
export class PauseForAuthorization extends Error {
}
export class ModelAuthorizationUnavailable extends Error {
}
const tokenRequired = "The tool's provider requires authorization. Authorize it before asking to run this tool again.";
const tokenRejected = "The tool's provider rejected the token immediately after authorization.";
function checkedToken(result) {
    if (typeof result?.token !== "string" || result.token.trim().length === 0 ||
        (result.expiresAt !== undefined && (!Number.isFinite(result.expiresAt) || result.expiresAt <= Date.now()))) {
        throw new Error("The tool's provider returned a missing or expired token.");
    }
    return result;
}
export function inlineToolAuthorization(input) {
    const phase = input.phase;
    let context;
    const cached = new Map();
    const secrets = new Set();
    const outcome = {};
    let anonymous;
    let challenge;
    let phaseConsumed = false;
    let terminal;
    let revoke;
    const resolve = (provider, options) => {
        if (options?.displayName !== undefined && (typeof options.displayName !== "string" || !options.displayName.trim() || options.displayName.length > 160)) {
            throw new Error("An inline authorization display name must contain between 1 and 160 characters.");
        }
        const auth = normalizeAuthorizationSpec(provider, "ctx.getToken:", "provider");
        const authorization = options?.displayName === undefined ? auth : { ...auth, displayName: options.displayName };
        const connector = auth.vercelConnect?.connector;
        let key = options?.authKey;
        if (key !== undefined) {
            if (typeof key !== "string")
                throw new Error("An inline authorization key must be a string.");
            key = assertAuthKey(key, 'ctx.getToken: The "options.authKey" field');
        }
        else if (connector !== undefined)
            key = `${input.tool}__${sanitizeScopeSegment(connector)}`;
        else {
            if (anonymous !== undefined && anonymous !== provider) {
                throw new Error("Multiple inline authorization providers without metadata require distinct options.authKey values.");
            }
            anonymous = provider;
            key = `${input.tool}__inline_auth`;
        }
        if (key.length > 256)
            throw new Error("An inline authorization key must be at most 256 characters.");
        if (context === undefined) {
            context = new ContextContainer();
            context.set(AuthKey, callerAuth(input.caller.auth));
            setSteeredBy(context, input.caller.steeredBy, input.caller.steeredByUnidentified);
        }
        const principal = resolveConnectionPrincipal(input.tool, authorization, context);
        const name = input.modelScope ?? INLINE_SIGN_IN_PREFIX + digest([input.agent, input.tool, principalKey(principal), key]);
        const binding = digest([
            name, input.revision, input.caller.sessionId, input.caller.turnId, input.callId,
            ...(input.modelScope === undefined ? [] : [input.agent, input.tool, taskOwner(input.caller.auth)]),
        ]);
        return {
            authorization, principal, connection: options?.connection ?? { url: "" },
            request: { name, binding, revision: input.revision },
        };
    };
    const matches = (site) => phase?.request.name === site.request.name && phase.request.binding === site.request.binding;
    const fail = (message) => {
        terminal ??= message;
        throw new Error(message);
    };
    const gate = (site) => {
        if (input.modelScope !== undefined && (!input.interactive || !supportsInteractiveAuthorization(site.authorization))) {
            throw new ModelAuthorizationUnavailable();
        }
        if (!supportsInteractiveAuthorization(site.authorization))
            fail(tokenRequired);
        if (input.claude)
            fail("The Claude Code harness cannot start interactive tool sign-in.");
        if (!input.interactive)
            fail("Interactive tool sign-in is unavailable for this call.");
    };
    const stop = (site) => {
        if (phase?.type === "resume" && matches(site))
            return fail(tokenRejected);
        gate(site);
        if (phase !== undefined && !phaseConsumed && !matches(site)) {
            return fail("The tool did not reach the authorization provider that started this sign-in.");
        }
        outcome.request ??= site.request;
        throw new PauseForAuthorization();
    };
    const begin = (site) => challenge ??= (async () => {
        if (phase?.type !== "start")
            return;
        gate(site);
        if (input.publicUrl === undefined) {
            fail(`Interactive tool sign-in needs a callback URL. Set ${PUBLIC_URL_ENV} to the public address of the callback route.`);
        }
        try {
            const started = await startConnectionSignIn({
                connectionName: site.request.name,
                description: "",
                protocol: "mcp",
                url: site.connection.url,
                authorization: site.authorization,
            }, input.caller, { attemptId: phase.attemptId, nonce: phase.nonce, publicUrl: input.publicUrl }, site.connection);
            const json = JSON.stringify(started);
            if (Buffer.byteLength(json) > SIGN_IN_CALLBACK_BYTES)
                fail("The provider returned an oversized authorization challenge.");
            if (containsSecret(json))
                fail("The provider returned a credential in its authorization challenge.");
            const serialized = JSON.parse(json);
            outcome.started = serialized.principal.type === "user"
                ? { ...serialized, principal: { ...serialized.principal, attributes: {} } }
                : serialized;
        }
        catch {
            fail(terminal ?? "The tool's provider could not start authorization.");
        }
    })();
    const exchange = async (site) => {
        if (phase?.type !== "resume" || !supportsInteractiveAuthorization(site.authorization)) {
            return fail("The tool's authorization provider changed before the callback could be exchanged.");
        }
        const { completed } = phase;
        const report = (ok, reason) => {
            outcome.signedIn = { name: completed.name, attemptId: completed.attemptId, ok, ...(reason && { reason }) };
        };
        if (completed.name !== site.request.name || completed.principal === undefined ||
            principalKey(completed.principal) !== principalKey(site.principal)) {
            report(false, "principal_mismatch");
            return fail("The sign-in no longer matches the tool's caller.");
        }
        if (completed.callback.params.error === SIGN_IN_DECLINED) {
            report(false, SIGN_IN_DECLINED);
            return fail("The user declined the tool's sign-in.");
        }
        try {
            const interactive = site.authorization;
            const result = checkedToken(await interactive.completeAuthorization({
                callbackUrl: completed.callbackUrl,
                callback: completed.callback,
                resume: completed.resume,
                principal: site.principal,
                connection: site.connection,
            }));
            phaseConsumed = true;
            report(true);
            return result;
        }
        catch (error) {
            const declined = isConnectionAuthorizationFailedError(error) && error.reason === SIGN_IN_DECLINED;
            report(false, declined ? SIGN_IN_DECLINED : "exchange_failed");
            return fail(declined ? "The user declined the tool's sign-in." : "The tool's provider could not exchange the authorization callback.");
        }
    };
    const containsSecret = (text) => {
        for (const secret of secrets)
            if (text.includes(secret))
                return true;
        return false;
    };
    const rememberSecret = (token) => {
        secrets.add(token);
        secrets.add(encodeURIComponent(token.toWellFormed()));
        secrets.add(Buffer.from(token).toString("base64"));
        secrets.add(Buffer.from(token).toString("base64url"));
    };
    const siteFor = (provider, options) => {
        try {
            return resolve(provider, options);
        }
        catch (error) {
            return fail(error instanceof Error ? error.message : "The tool's authorization provider is invalid.");
        }
    };
    const methods = {
        async getToken(provider, options) {
            if (terminal !== undefined)
                throw new Error(terminal);
            const site = siteFor(provider, options);
            if (phase?.type === "start" && matches(site)) {
                await begin(site);
                throw new PauseForAuthorization();
            }
            if (input.modelScope !== undefined && phase !== undefined && !matches(site)) {
                return fail("The model definition changed during sign-in.");
            }
            const key = site.request.name;
            const pending = cached.get(key);
            if (pending) {
                const resolved = await pending;
                if (resolved.expiresAt === undefined || resolved.expiresAt > Date.now())
                    return resolved;
                if (phase?.type === "resume" && matches(site))
                    return fail(tokenRejected);
                cached.delete(key);
            }
            const read = (async () => {
                try {
                    const result = checkedToken(phase?.type === "resume" && matches(site)
                        ? await exchange(site)
                        : await site.authorization.getToken({ principal: site.principal, connection: site.connection }));
                    rememberSecret(result.token);
                    return result;
                }
                catch (error) {
                    if (terminal !== undefined)
                        throw new Error(terminal);
                    if (isConnectionAuthorizationRequiredError(error))
                        return stop(site);
                    if (input.modelScope !== undefined && isConnectionAuthorizationFailedError(error))
                        throw error;
                    return fail("The tool's provider could not supply a token.");
                }
            })();
            cached.set(key, read);
            try {
                return await read;
            }
            catch (error) {
                if (cached.get(key) === read)
                    cached.delete(key);
                throw error;
            }
        },
        requireAuth(provider, options) {
            if (terminal !== undefined)
                throw new Error(terminal);
            const site = siteFor(provider, options);
            if (phase?.type === "start" && matches(site)) {
                void begin(site).catch(() => undefined);
                throw new PauseForAuthorization();
            }
            if (site.authorization.evict !== undefined) {
                revoke ??= async () => {
                    await site.authorization.evict?.({ principal: site.principal, connection: site.connection });
                };
            }
            return stop(site);
        },
    };
    return {
        ...methods,
        async forget(provider) {
            const site = siteFor(provider);
            cached.delete(site.request.name);
            try {
                await site.authorization.evict?.({ principal: site.principal, connection: site.connection });
            }
            catch {
            }
        },
        async interrupted() {
            if (challenge !== undefined)
                await challenge.catch(() => undefined);
            if (revoke !== undefined && outcome.request !== undefined) {
                const evict = revoke;
                revoke = undefined;
                await evict().catch(() => undefined);
            }
            const pending = outcome.request !== undefined || outcome.started !== undefined;
            const error = terminal ?? (phase !== undefined && !pending && !phaseConsumed && outcome.signedIn === undefined
                ? "The tool did not reach the recorded authorization site." : undefined);
            return {
                ...(Object.keys(outcome).length > 0 && { inlineAuth: outcome }),
                ...(error !== undefined && { error }),
            };
        },
        redactError(error) {
            if (secrets.size === 0)
                return error;
            const message = error instanceof Error ? error.message : String(error);
            const safeMessage = containsSecret(message) ? "The tool failed after resolving a credential." : message;
            if (error instanceof ApplicationFailure) {
                const type = error.type && !containsSecret(error.type) ? error.type : undefined;
                return ApplicationFailure.create({
                    message: safeMessage,
                    type,
                    nonRetryable: error.nonRetryable ?? undefined,
                    nextRetryDelay: error.nextRetryDelay ?? undefined,
                    category: error.category ?? undefined,
                });
            }
            return new Error(safeMessage);
        },
        pendingSecretSuffix(text) {
            let length = 0;
            for (const secret of secrets) {
                if (secret.length > 4096)
                    continue;
                let at = Math.max(0, text.length - secret.length + 1);
                while ((at = text.indexOf(secret[0], at)) !== -1 && text.length - at > length) {
                    if (secret.startsWith(text.slice(at))) {
                        length = text.length - at;
                        break;
                    }
                    at++;
                }
            }
            return length;
        },
        safeOutput(output) {
            if (secrets.size === 0 || output === undefined)
                return true;
            try {
                let safe = true;
                JSON.stringify(output, (key, item) => {
                    if (containsSecret(key) || (typeof item === "string" && containsSecret(item)))
                        safe = false;
                    return item;
                });
                return safe;
            }
            catch {
                return false;
            }
        },
    };
}
