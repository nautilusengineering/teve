import { isDynamic } from "../define.js";
import { digest } from "../dynamic-step.js";
import { expectObjectRecord, expectOnlyKnownKeys } from "../shared.js";
export function readRemoteAgent(value, file) {
    const message = `${file} must export defineRemoteAgent with a worker queue, internal agent and authorization policy.`;
    const record = expectObjectRecord(value, message);
    expectOnlyKnownKeys(record, ["kind", "agent", "taskQueue", "description", "authorize", "tool"], message);
    if (record.kind !== "remote" || typeof record.agent !== "string" ||
        !/^[\w-]{1,64}\/subagents\/[\w-]{1,64}$/.test(record.agent) ||
        typeof record.taskQueue !== "string" || !/^[\w.-]{1,255}$/.test(record.taskQueue) ||
        typeof record.authorize !== "function")
        throw new Error(message);
    visibility(record, file);
    return record;
}
export function allowsRemote(route, auth) {
    if (!auth || auth.principalType === "anonymous" || !auth.principalId || !auth.authenticator)
        return false;
    try {
        return route.authorize(structuredClone(auth)) === true;
    }
    catch {
        return false;
    }
}
export function routeId(route) {
    return digest(JSON.stringify([route.taskQueue, route.agent]));
}
function visibility(record, file) {
    if (typeof record.description !== "string" || !record.description.trim() ||
        (record.tool !== undefined && record.tool !== false)) {
        throw new Error(`${file}: a subagent needs a description and can set tool to false.`);
    }
    return { description: record.description.trim(), exposed: record.tool !== false };
}
export async function resolveSpecialist(source, context, routes) {
    const { name, agent, file, definition } = source;
    const value = isDynamic(definition) ? await definition.resolve(context) : definition;
    if (value === null)
        return;
    if (source.remote) {
        const route = readRemoteAgent(value, file);
        if (!allowsRemote(route, context.session.auth.current))
            return;
        routes.set(agent, route);
        return { name, agent, description: route.description.trim(), exposed: route.tool !== false, route: routeId(route) };
    }
    const message = `${file}: return defineAgent with a static model and description, or null.`;
    const record = expectObjectRecord(value, message);
    expectOnlyKnownKeys(record, ["description", "model", "tool"], message);
    if (typeof record.model !== "string" || !record.model.trim() || record.model.length > 256)
        throw new Error(message);
    return { name, agent, ...visibility(record, file), specialistModel: record.model };
}
