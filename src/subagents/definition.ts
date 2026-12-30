import type { SessionAuthContext } from "../channels/shims/channel.js";
import { isDynamic, type Dynamic, type DynamicContext, type QueueAgentDefinition, type RemoteAgentDefinition } from "../define.js";
import { digest } from "../dynamic-step.js";
import type { TaskTarget } from "../execution/tasks/types.js";
import { expectObjectRecord, expectOnlyKnownKeys } from "../shared.js";

export function readQueueAgent(value: unknown, file: string): QueueAgentDefinition {
  const message = `${file} must export defineQueueAgent with a worker queue, internal agent and authorization policy.`;
  const record = expectObjectRecord(value, message);
  expectOnlyKnownKeys(record, ["kind", "agent", "taskQueue", "description", "authorize", "tool"], message);
  if (record.kind !== "remote" || typeof record.agent !== "string" ||
      !/^[\w-]{1,64}\/subagents\/[\w-]{1,64}$/.test(record.agent) ||
      typeof record.taskQueue !== "string" || !/^[\w.-]{1,255}$/.test(record.taskQueue) ||
      typeof record.authorize !== "function") throw new Error(message);
  visibility(record, file);
  return record as unknown as QueueAgentDefinition;
}

export function allowsRemote(route: QueueAgentDefinition, auth: SessionAuthContext | null) {
  if (!auth || auth.principalType === "anonymous" || !auth.principalId || !auth.authenticator) return false;
  try {
    return route.authorize(structuredClone(auth)) === true;
  } catch {
    return false;
  }
}

export function routeId(route: QueueAgentDefinition) {
  return digest(JSON.stringify([route.taskQueue, route.agent]));
}

function visibility(record: Record<string, unknown>, file: string) {
  if (typeof record.description !== "string" || !record.description.trim() ||
      (record.tool !== undefined && record.tool !== false)) {
    throw new Error(`${file}: a subagent needs a description and can set tool to false.`);
  }
  return { description: record.description.trim(), exposed: record.tool !== false };
}

export interface ConditionalAgent {
  name: string;
  agent: string;
  file: string;
  definition: Dynamic<unknown> | QueueAgentDefinition;
  remote?: true;
}

export async function resolveSpecialist(
  source: ConditionalAgent, context: DynamicContext, routes: Map<string, QueueAgentDefinition>,
): Promise<TaskTarget | undefined> {
  const { name, agent, file, definition } = source;
  const value = isDynamic(definition) ? await (definition as Dynamic<unknown>).resolve(context) : definition;
  if (value === null) return;
  if (source.remote) {
    const route = readQueueAgent(value, file);
    if (!allowsRemote(route, context.session.auth.current)) return;
    routes.set(agent, route);
    return { name, agent, description: route.description.trim(), exposed: route.tool !== false, route: routeId(route) };
  }
  const message = `${file}: return defineAgent with a static model and description, or null.`;
  const record = expectObjectRecord(value, message);
  expectOnlyKnownKeys(record, ["description", "model", "tool"], message);
  if (typeof record.model !== "string" || !record.model.trim() || record.model.length > 256) throw new Error(message);
  return { name, agent, ...visibility(record, file), specialistModel: record.model };
}

export function readHttpAgent(value: unknown, file: string): RemoteAgentDefinition {
  const message = `${file} must export defineRemoteAgent with an HTTP(S) URL and a description.`;
  const record = expectObjectRecord(value, message);
  expectOnlyKnownKeys(record, ["kind", "url", "description", "path", "auth", "headers", "forwardPrincipal", "tool"], message);
  if (record.kind !== "remote" || typeof record.description !== "string" || !record.description.trim() ||
      (typeof record.url !== "string" && typeof record.url !== "function") ||
      typeof record.path !== "string" || !/^\/(?![\/\\])/.test(record.path) ||
      (record.auth !== undefined && typeof record.auth !== "function") ||
      (record.headers !== undefined && typeof record.headers !== "function" &&
        (record.headers === null || typeof record.headers !== "object" || Array.isArray(record.headers))) ||
      (record.forwardPrincipal !== undefined && typeof record.forwardPrincipal !== "boolean") ||
      (record.tool !== undefined && typeof record.tool !== "boolean" && record.tool !== "deferred")) throw new Error(message);
  if (record.tool === "deferred") throw new Error(`${file}: deferred HTTP subagents are unavailable. Use true or false for tool.`);
  return record as unknown as RemoteAgentDefinition;
}
