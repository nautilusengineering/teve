import { createNativeCompactionProfile, stripAssistantParts, } from "./native-record.js";
const RECORD_KIND = "openai.compaction";
export function supportsOpenAICompaction(model) {
    const provider = model.provider.toLowerCase();
    return (provider === "openai" ||
        provider === "openai.responses" ||
        (provider.split(".")[0] === "gateway" && model.modelId.toLowerCase().startsWith("openai/")));
}
function isRecordPart(part) {
    return part.type === "custom" && part.kind === RECORD_KIND;
}
function holdsRecord(message) {
    return (message.role === "assistant" &&
        Array.isArray(message.content) &&
        message.content.some(isRecordPart));
}
function lastRecordIndex(messages) {
    return messages.findLastIndex(holdsRecord);
}
export function withoutOpenAICompaction(messages) {
    return stripAssistantParts(messages, isRecordPart);
}
export function openaiUnreadableWarning(messages, model) {
    if (lastRecordIndex(messages) === -1)
        return undefined;
    return `The history holds an OpenAI compaction record that ${model.provider} ${model.modelId} cannot read, so eve leaves it out of the request and the model loses what it held. Switch back to the OpenAI Responses API, or compact again with a text strategy.`;
}
export const openaiNativeCompaction = createNativeCompactionProfile({
    assertReply: (ctx, { messages }) => {
        const last = messages.at(-1);
        if (last === undefined || !holdsRecord(last)) {
            throw new Error(`${ctx.model.provider} ${ctx.model.modelId} answered the compaction request without a compaction record.`);
        }
    },
    gatewayOnlyError: (configured) => `OpenAI compaction, a compaction request or a stored record, only works on OpenAI, and this agent's gateway.only (${configured.join(", ")}) excludes openai, so eve did not send the history.`,
    gatewayVendor: "openai",
    isTrigger: (providerOptions) => providerOptions?.openai?.compactionTrigger === true,
    recordAt: lastRecordIndex,
    triggerOptions: () => ({ openai: { compactionTrigger: true } }),
});
