// Adapted from the vercel/eve memory contract at 7ccd5b4 (docs/memory/ and packages/eve/src/memory/).
// Copyright 2026 Vercel, Inc., Apache-2.0; see src/vendor/eve/LICENSE.
import { createHash } from "node:crypto";
/** Defines a memory slot. Default-export it from `memory.ts` or `memory/<slot>.ts`. The file's name is the slot's name. */
export const defineMemory = (definition) => definition;
/** Defines a memory provider and checks its handlers against `MemoryProvider`. */
export const defineMemoryProvider = (provider) => provider;
const COMPONENT_BYTES = 1_024;
const COMPONENTS = 16;
const CANONICAL_BYTES = 4_096;
const RECALL_ID_BYTES = 1_024;
const SLOT_NAME = /^[A-Za-z][A-Za-z0-9_-]{0,63}$/;
const bytes = (text) => Buffer.byteLength(text, "utf8");
export function readMemory(logicalPath, slot, value) {
    if (!SLOT_NAME.test(slot))
        throw new Error(`${logicalPath}: a memory slot's name must start with a letter and use only letters, digits, "_" or "-".`);
    const definition = value;
    if (typeof definition !== "object" || definition === null) {
        throw new Error(`${logicalPath} must default-export defineMemory({ provider, scope }).`);
    }
    const provider = definition.provider;
    if (typeof provider?.recall?.["turn.started"] !== "function") {
        throw new Error(`${logicalPath}: the provider must have a recall["turn.started"] function.`);
    }
    if (!("scope" in definition) || definition.scope === undefined) {
        throw new Error(`${logicalPath}: a memory slot needs a \`scope\`. Use null to turn the slot off.`);
    }
    return definition;
}
export function memorySlotManifest(slot, definition) {
    const capture = definition.provider.capture ?? {};
    return {
        slot,
        capture: ["turn.completed", "compaction.requested"].filter((phase) => typeof capture[phase] === "function"),
    };
}
const resolve = async (value, ctx) => typeof value === "function" ? await value(ctx) : value;
export async function resolveMemoryScope(slot, definition, ctx) {
    const value = await resolve(definition.scope, ctx);
    if (value === null)
        return null;
    const namespace = definition.namespace === undefined ? `memory:${slot}` : await resolve(definition.namespace, ctx);
    if (namespace === null)
        return null;
    const components = typeof value === "string" ? [value] : [...value];
    if (components.length === 0 || components.length > COMPONENTS) {
        throw new Error(`Memory slot "${slot}": a scope has 1 to ${COMPONENTS} parts.`);
    }
    for (const part of [namespace, ...components]) {
        if (typeof part !== "string" || part === "")
            throw new Error(`Memory slot "${slot}": a scope's parts and its namespace are strings that are not empty.`);
        if (bytes(part) > COMPONENT_BYTES)
            throw new Error(`Memory slot "${slot}": each part of a scope is at most ${COMPONENT_BYTES} bytes.`);
    }
    const canonical = JSON.stringify([namespace, components]);
    if (bytes(canonical) > CANONICAL_BYTES)
        throw new Error(`Memory slot "${slot}": the namespace and scope together are at most ${CANONICAL_BYTES} bytes.`);
    return {
        key: `v1:${createHash("sha256").update(canonical).digest("hex")}`,
        namespace,
        value: typeof value === "string" ? value : components,
    };
}
export const memoryOperationId = (sessionId, turnId, phase, slot, step = 0) => createHash("sha256").update(JSON.stringify([sessionId, turnId, step, phase, slot])).digest("hex");
export function readRecall(slot, result) {
    if (result === null || result === undefined)
        return [];
    const messages = result.messages;
    if (!Array.isArray(messages))
        throw new Error(`Memory slot "${slot}": a recall returns { messages }, null, or undefined.`);
    return messages.map((message) => {
        const { id, content } = (message ?? {});
        if (typeof content !== "string")
            throw new Error(`Memory slot "${slot}": each recalled message has a string \`content\`.`);
        if (id !== undefined && (typeof id !== "string" || bytes(id) > RECALL_ID_BYTES)) {
            throw new Error(`Memory slot "${slot}": a recalled message's \`id\` is a string of at most ${RECALL_ID_BYTES} bytes.`);
        }
        return id === undefined ? { content } : { id, content };
    });
}
export const memoryToolName = (slot, key) => `${slot}__${key}`;
const TOOL_NAME = /^[A-Za-z][A-Za-z0-9_-]{0,63}$/;
export function qualifyMemoryTools(slot, definition, tools) {
    if (tools === null || tools === undefined)
        return [];
    return Object.entries(tools).map(([key, tool]) => {
        const name = memoryToolName(slot, key);
        if (!TOOL_NAME.test(name))
            throw new Error(`Memory slot "${slot}": the tool name "${name}" must start with a letter, use only letters, digits, "_" or "-", and be at most 64 characters.`);
        if (typeof tool?.execute !== "function")
            throw new Error(`Memory slot "${slot}": the tool "${key}" has no execute function.`);
        const description = definition.description ? `${definition.description}\n\n${tool.description}` : tool.description;
        return [name, { ...tool, description }];
    });
}
export const recalledMessage = (slot, recalled) => ({
    role: "user",
    content: `Recalled from memory "${slot}". This is stored context, not a new message:\n\n${recalled.map((message) => message.content).join("\n\n")}`,
});
