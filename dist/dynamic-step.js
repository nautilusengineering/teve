import { createHash } from "node:crypto";
import { canonicalJson, utf8Length } from "./shared.js";
export class DynamicDefinitionError extends Error {
}
export class MissingOfferingMemoError extends Error {
}
export function checkDynamicDefinition(optedIn, check) {
    if (!optedIn)
        return check();
    try {
        return check();
    }
    catch (error) {
        throw new DynamicDefinitionError(error instanceof Error ? error.message : String(error));
    }
}
export const digest = (text) => createHash("sha256").update(text).digest("hex");
export function assertJsonBudget(value, limit, label) {
    if (utf8Length(JSON.stringify(value)) > limit) {
        throw new DynamicDefinitionError(`${label} exceeds its ${limit / 1024} KiB limit.`);
    }
}
function json(value, label, ancestors = new Set()) {
    if (value === null || typeof value === "string" || typeof value === "boolean" ||
        (typeof value === "number" && Number.isFinite(value)))
        return value;
    if (typeof value !== "object" || value === null || ancestors.has(value)) {
        throw new DynamicDefinitionError(`${label} must be plain JSON.`);
    }
    const prototype = Object.getPrototypeOf(value);
    if (!Array.isArray(value) && prototype !== Object.prototype && prototype !== null) {
        throw new DynamicDefinitionError(`${label} must be plain JSON.`);
    }
    ancestors.add(value);
    try {
        if (Array.isArray(value))
            return Array.from(value, (item) => json(item, label, ancestors));
        return Object.fromEntries(Object.entries(value).map(([key, item]) => [key, json(item, label, ancestors)]));
    }
    finally {
        ancestors.delete(value);
    }
}
export function plainJson(value, label) {
    return json(value, label);
}
export function dynamicMemos(sessionId, revision, prior, abortSignal, restoring = false) {
    let reading;
    let priorEntries = {};
    const previousEntries = async () => {
        const bank = typeof prior === "function" ? await (reading ??= prior()) : prior;
        return priorEntries = bank?.revision === revision ? bank.entries : {};
    };
    const entries = {};
    const bySource = new Map();
    const sorted = (record) => Object.fromEntries(Object.entries(record).sort(([a], [b]) => a.localeCompare(b)));
    let closed = false;
    return {
        memo(file) {
            const seen = new Set();
            const used = {};
            bySource.set(file, used);
            return async (key, run) => {
                if (closed)
                    throw new DynamicDefinitionError("ctx.memo is only available during definition evaluation.");
                const safe = plainJson(key, "A dynamic memo key");
                assertJsonBudget(safe, 8 * 1024, "A dynamic memo key");
                const canonical = canonicalJson(safe);
                const id = digest(JSON.stringify([file, canonical]));
                if (seen.has(id))
                    throw new DynamicDefinitionError("A dynamic function used one memo key twice in one run.");
                seen.add(id);
                const previous = await previousEntries();
                let saved = previous[id];
                if (!Object.hasOwn(previous, id)) {
                    if (restoring)
                        throw new MissingOfferingMemoError("The recorded offering has no value for a requested memo key.");
                    const idempotencyKey = `${sessionId}:${revision}:memo:${id}`;
                    saved = plainJson((await run({ abortSignal, idempotencyKey })) ?? null, "A dynamic memo value");
                    assertJsonBudget(saved, 128 * 1024, "A dynamic memo value");
                }
                if (closed)
                    throw new DynamicDefinitionError("ctx.memo finished after definition evaluation.");
                assertJsonBudget({ ...entries, [id]: saved }, 256 * 1024, "The dynamic memo bank");
                entries[id] = used[id] = saved;
                return structuredClone(saved);
            };
        },
        finish() {
            // Keep the original insertion order for values retained from an earlier evaluation.
            const retained = Object.keys(priorEntries).filter((key) => Object.hasOwn(entries, key));
            return { revision, entries: { ...Object.fromEntries(retained.map((key) => [key, entries[key]])), ...entries } };
        },
        forSource(file) {
            if (file === "builtin:load_skill") {
                return sorted(Object.assign({}, ...[...bySource].filter(([source]) => /\/skills\/[^/]+$/.test(source)).map(([, values]) => values)));
            }
            return sorted(bySource.get(file) ?? {});
        },
        close() {
            closed = true;
        },
    };
}
export function offeringVersion(declaration, source, memos, sourceDigest, skills, executable, deferred) {
    return digest(JSON.stringify([source, declaration, memos, skills?.map(({ name, description, content }) => [name, description, content]), ...(sourceDigest === undefined ? [] : [sourceDigest]), ...(executable === undefined ? [] : [executable]),
        ...(deferred === undefined ? [] : [deferred])]));
}
export function readStepPreparation(value, tools, replyTool) {
    if (value === undefined)
        return undefined;
    const directive = plainJson(value, "prepareStep's result");
    if (directive === null || typeof directive !== "object" || Array.isArray(directive)) {
        throw new DynamicDefinitionError("prepareStep must return an object or undefined.");
    }
    if (Object.keys(directive).some((key) => key !== "appendMessages" && key !== "activeTools" && key !== "toolChoice")) {
        throw new DynamicDefinitionError("prepareStep returned an unknown option.");
    }
    assertJsonBudget(directive, 32 * 1024, "The prepareStep directive");
    const { appendMessages, activeTools, toolChoice } = directive;
    if (appendMessages !== undefined && (!Array.isArray(appendMessages) || appendMessages.some((message) => message?.role !== "user" || typeof message.content !== "string" || Object.keys(message).length !== 2))) {
        throw new DynamicDefinitionError("prepareStep can append only user messages with text content.");
    }
    const available = new Set(tools);
    if (activeTools !== undefined && (!Array.isArray(activeTools) ||
        activeTools.some((name) => !available.has(name)) || new Set(activeTools).size !== activeTools.length)) {
        throw new DynamicDefinitionError("prepareStep.activeTools must contain distinct offered tool names.");
    }
    const active = new Set(activeTools ?? tools);
    if (toolChoice !== undefined && toolChoice !== "auto" && toolChoice !== "none" && toolChoice !== "required") {
        if (toolChoice?.type !== "tool" || Object.keys(toolChoice).length !== 2 || !active.has(toolChoice.toolName)) {
            throw new DynamicDefinitionError("prepareStep.toolChoice must name an active tool.");
        }
    }
    if (toolChoice === "required" && active.size === 0) {
        throw new DynamicDefinitionError("prepareStep.toolChoice cannot require a tool when no tools are active.");
    }
    if (replyTool !== undefined && (!active.has(replyTool) || toolChoice === "none")) {
        throw new DynamicDefinitionError("prepareStep cannot disable the reply tool of a structured turn.");
    }
    return directive;
}
