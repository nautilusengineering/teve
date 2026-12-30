import { createNativeCompactionProfile, stripAssistantParts, } from "./native-record.js";
import { isObject } from "../../shared/guards.js";
const COMPACTING_MODEL = /claude-(?:(?:opus|sonnet|haiku)-5(?:[.-]|$)|fable-|(?:opus-4[.-][678]|sonnet-4[.-]6)(?:[.-]|$))/;
export function supportsAnthropicCompaction(model) {
    const provider = model.provider.toLowerCase();
    const modelId = model.modelId.toLowerCase();
    const anthropic = provider.split(".")[0] === "gateway"
        ? modelId.startsWith("anthropic/")
        : provider.includes("anthropic") ||
            (provider.includes("bedrock") && modelId.includes("anthropic"));
    return anthropic && COMPACTING_MODEL.test(modelId);
}
function compactionPartOf(part) {
    if (part.type !== "text" || !isObject(part.providerOptions))
        return undefined;
    const anthropic = part.providerOptions.anthropic;
    if (!isObject(anthropic) || anthropic.type !== "compaction")
        return undefined;
    return { signed: typeof anthropic.signature === "string" };
}
function compactionOf(message) {
    if (message.role !== "assistant" || !Array.isArray(message.content))
        return undefined;
    for (const part of message.content) {
        const found = compactionPartOf(part);
        if (found !== undefined)
            return found;
    }
    return undefined;
}
export function holdsAnthropicCompaction(message) {
    return message !== undefined && compactionOf(message) !== undefined;
}
function lastCompactionIndex(messages) {
    return messages.findLastIndex(holdsAnthropicCompaction);
}
export function withoutAnthropicCompaction(messages) {
    return stripAssistantParts(messages, (part) => compactionPartOf(part) !== undefined);
}
export function anthropicUnreadableWarning(messages, model) {
    if (lastCompactionIndex(messages) === -1)
        return undefined;
    return `The history holds an Anthropic compaction block that ${model.provider} ${model.modelId} cannot read, so eve leaves it out of the request and the model loses what it held. Switch back to Anthropic, or compact again with a text strategy.`;
}
export const anthropicNativeCompaction = createNativeCompactionProfile({
    assertReply: (ctx, { finishReason, messages }) => {
        const last = messages.at(-1);
        const block = last === undefined ? undefined : compactionOf(last);
        if (block === undefined) {
            throw new Error(`${ctx.model.provider} ${ctx.model.modelId} answered the compaction request without a compaction block (finish reason: ${finishReason}).`);
        }
        if (!block.signed) {
            throw new Error(`${ctx.model.provider} ${ctx.model.modelId} answered the compaction request with an unsigned compaction block, which cannot be replayed.`);
        }
    },
    gatewayOnlyError: (configured) => `Anthropic compaction, a compaction request or a stored compaction block, only works on Anthropic, and this agent's gateway.only (${configured.join(", ")}) excludes anthropic, so eve did not send the history.`,
    gatewayVendor: "anthropic",
    isTrigger: (providerOptions) => providerOptions?.anthropic?.compaction !== undefined,
    recordAt: lastCompactionIndex,
    triggerOptions: () => ({ anthropic: { compaction: { type: "summarize" } } }),
});
