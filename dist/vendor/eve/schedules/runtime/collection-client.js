import { randomUUID } from "node:crypto";
import { isDeepStrictEqual } from "node:util";
import { createScheduleProviderContext } from "../../../../schedules/shims/eve.js";
import { requireCompiledBundle } from "../../../../schedules/shims/eve.js";
import { activeSessionRuntime, installedDurableHost, installedInProcessRuntime, } from "../../../../schedules/shims/eve.js";
import { steeredModelCall, turnSteeredMessage } from "../../connections/runtime/identity-hold.js";
import { projectScheduleRecord } from "./record.js";
import { byPrincipal } from "../scope.js";
import { createScheduleCollectionPayload, validateSchedulePayload, } from "./payload.js";
import { resolveScheduleTiming, validateScheduleListLimit, validateScheduleName, } from "./validation.js";
function noScheduledRuns() {
    throw new Error("This host keeps no scheduled runs: run a schedule's occurrence from a deployed agent.");
}
const NO_SCHEDULED_RUNS = {
    createSession: async () => noScheduledRuns(),
    dispatchContinuation: async () => noScheduledRuns(),
    dispatchSession: async () => noScheduledRuns(),
    getEventStream: async () => noScheduledRuns(),
    getLineStream: async () => noScheduledRuns(),
    getStreamTailIndex: async () => noScheduledRuns(),
    resolveContinuation: async () => noScheduledRuns(),
};
export function createScheduleCollectionClient(definition, callContext) {
    const nextOperationId = callContext.operationId ?? randomUUID;
    const contextFor = (operation, name) => {
        const context = { ...callContext, operation };
        if (name !== undefined)
            context.name = name;
        return context;
    };
    const resolveNamespace = async (operation, name) => {
        if (steeredModelCall(callContext.ctx))
            throw new Error(turnSteeredMessage("dynamic schedules"));
        const context = contextFor(operation, name);
        const scope = definition.scope === undefined
            ? byPrincipal(context)
            : await definition.scope({ ...context, operation });
        if (scope === null)
            throw new Error(`Schedule ${operation} is not available in this context.`);
        validateScope(scope);
        const provider = createScheduleProviderContext({
            abortSignal: callContext.abortSignal,
            application: callContext.application,
            bundle: () => requireCompiledBundle(callContext.ctx),
            collection: callContext.collection,
            runtime: () => {
                const inProcess = installedInProcessRuntime();
                if (inProcess !== undefined)
                    return inProcess;
                if (installedDurableHost() === undefined)
                    return NO_SCHEDULED_RUNS;
                return activeSessionRuntime({
                    compiledArtifactsSource: requireCompiledBundle(callContext.ctx).compiledArtifactsSource,
                });
            },
            definition,
            operationId: nextOperationId(),
            scope,
        });
        return { scope, provider };
    };
    const prepareEnvelope = async (value, scope, operation, name, expression) => {
        const creator = principalReference(callContext.session.auth.current);
        if (creator === null)
            throw new Error("Writing a schedule payload requires an authenticated principal.");
        const validated = await validateSchedulePayload(definition.inputSchema, value);
        const preparedPayload = (definition.preparePayload === undefined
            ? validated
            : await definition.preparePayload(validated, {
                ...contextFor(operation, name),
                operation,
                name,
                expression,
            }));
        return createScheduleCollectionPayload({
            application: callContext.application,
            collection: callContext.collection,
            envelope: { version: 3, payload: preparedPayload, scope, principal: creator },
        }).envelope;
    };
    const validateTiming = async (timing) => {
        const expression = resolveScheduleTiming(timing);
        await definition.provider.validateExpression?.(expression);
    };
    const prepareUpdate = async (name, patch) => {
        const unsupported = Object.keys(patch).filter((key) => key !== "expression" && key !== "payload");
        if (unsupported.length > 0)
            throw new Error(`Schedule update does not support: ${unsupported.join(", ")}.`);
        if (patch.expression === undefined && patch.payload === undefined)
            throw new Error("Schedule update requires an expression or replacement payload.");
        const normalized = validateScheduleName(name);
        if (patch.expression !== undefined)
            await validateTiming(patch.expression);
        const { scope, provider } = await resolveNamespace("update", normalized);
        const stored = await definition.provider.get(provider, normalized);
        if (stored === null)
            throw new Error("Schedule was not found in the authorized scope.");
        const prepared = {
            name: normalized,
            namespace: provider.namespace,
            expression: patch.expression,
            envelope: patch.payload === undefined
                ? undefined
                : await prepareEnvelope(patch.payload, scope, "update", normalized, patch.expression ?? stored.expression),
        };
        return { prepared: snapshotPreparedWrite(prepared), provider };
    };
    const prepareCreation = async (input) => {
        const displayName = validateScheduleName(input.name);
        await validateTiming(input.expression);
        const { scope, provider } = await resolveNamespace("create", displayName);
        const prepared = snapshotPreparedWrite({
            displayName,
            expression: input.expression,
            envelope: await prepareEnvelope(input.payload, scope, "create", displayName, input.expression),
        });
        return { prepared, provider };
    };
    return {
        async prepareCreate(input) {
            return (await prepareCreation(input)).prepared;
        },
        async create(input, approved) {
            const { prepared, provider } = await prepareCreation(input);
            if (approved !== undefined && !isDeepStrictEqual(prepared, approved))
                throw new Error("Schedule creation changed after approval. Request a new creation approval; no schedule was written.");
            const name = `${prepared.displayName.slice(0, 218)}--${randomUUID()}`;
            const expression = resolveScheduleTiming(input.expression);
            const payload = createScheduleCollectionPayload({
                application: callContext.application,
                collection: callContext.collection,
                envelope: prepared.envelope,
            });
            return projectScheduleRecord(await definition.provider.create(provider, { expression, name, payload }));
        },
        async prepareUpdate(name, patch) {
            return (await prepareUpdate(name, patch)).prepared;
        },
        async update(name, patch, approved) {
            const { prepared, provider } = await prepareUpdate(name, patch);
            if (approved !== undefined && !isDeepStrictEqual(prepared, approved))
                throw new Error("Schedule update changed after approval. Request a new update approval; no schedule was written.");
            const update = {
                expression: prepared.expression === undefined
                    ? undefined
                    : resolveScheduleTiming(prepared.expression),
                payload: prepared.envelope === undefined
                    ? undefined
                    : createScheduleCollectionPayload({
                        application: callContext.application,
                        collection: callContext.collection,
                        envelope: prepared.envelope,
                    }),
            };
            return projectScheduleRecord(await definition.provider.update(provider, prepared.name, update));
        },
        async delete(name) {
            const normalized = validateScheduleName(name);
            const { provider } = await resolveNamespace("delete", normalized);
            return await definition.provider.delete(provider, normalized);
        },
        async disable(name) {
            const normalized = validateScheduleName(name);
            const { provider } = await resolveNamespace("disable", normalized);
            return projectScheduleRecord(await definition.provider.disable(provider, normalized));
        },
        async enable(name) {
            const normalized = validateScheduleName(name);
            const { provider } = await resolveNamespace("enable", normalized);
            return projectScheduleRecord(await definition.provider.enable(provider, normalized));
        },
        async get(name) {
            const normalized = validateScheduleName(name);
            const { provider } = await resolveNamespace("get", normalized);
            const record = await definition.provider.get(provider, normalized);
            return record === null ? null : projectScheduleRecord(record);
        },
        async invoke(name) {
            const normalized = validateScheduleName(name);
            const { provider } = await resolveNamespace("invoke", normalized);
            await definition.provider.invoke(provider, normalized);
        },
        async list(input = {}) {
            const limit = validateScheduleListLimit(input.limit);
            const { provider } = await resolveNamespace("list");
            const query = {};
            if (input.cursor?.trim())
                query.cursor = input.cursor.trim();
            if (limit !== undefined)
                query.limit = limit;
            const page = await definition.provider.list(provider, query);
            return { ...page, data: page.data.map(projectScheduleRecord) };
        },
    };
}
function snapshotPreparedWrite(prepared) {
    const json = JSON.stringify(prepared);
    if (Buffer.byteLength(json) > 64 * 1024)
        throw new Error("Prepared schedule write exceeds the 64 KB limit, including timing and payload.");
    return JSON.parse(json);
}
function principalReference(auth) {
    if (auth === null || auth.principalType === "anonymous" || auth.principalType === "runtime")
        return null;
    const reference = {
        type: auth.principalType,
        authenticator: auth.authenticator,
        principalId: auth.principalId,
    };
    if (auth.issuer !== undefined)
        reference.issuer = auth.issuer;
    if (auth.subject !== undefined)
        reference.subject = auth.subject;
    return reference;
}
function validateScope(scope) {
    const values = typeof scope === "string" ? [scope] : scope;
    if (values.length === 0 ||
        values.some((value) => typeof value !== "string" || value.trim().length === 0))
        throw new Error("Schedule scope must be a non-empty string or tuple of non-empty strings.");
}
