import { Context } from "@temporalio/activity";
import { readToolArtifact, toolArtifactTarget } from "./tool-artifacts.js";
import { artifactLabel, toolMediaHandle } from "./tool-media-ref.js";
function mediaPolicy({ model, params }) {
    const route = model.provider.toLowerCase();
    const id = model.modelId.toLowerCase();
    const direct = (provider) => route.startsWith(provider + ".");
    const gateway = route.startsWith("gateway");
    const tail = id.split("/").at(-1) ?? "";
    const claude = /^claude-(?:3(?:[.-]|$)|(?:sonnet|opus|haiku|fable)-[45](?:[.-]|$))/.test(tail);
    const claude1M = /^claude-(?:(?:sonnet|opus)-4[.-](?:[6-9]|[1-9]\d)|(?:sonnet|opus|fable)-5)(?:[.-]|$)/.test(tail);
    const openAI = /^(?:gpt-4o|gpt-4\.1|gpt-[56]|o[134])(?:[.-]|$)/.test(tail) && !/(?:audio|realtime|embedding|codex)/.test(tail);
    const gemini = /^gemini-(?:2\.5|3(?:\.\d+)?)-(?:flash|pro)(?:[.-]|$)/.test(tail);
    const anthropic = route === "anthropic.messages" && claude;
    const responses = route === "openai.responses" && openAI;
    const chatgpt = route === "chatgpt.responses" && openAI;
    const chat = (route === "openai.chat" || route.endsWith(".chat")) && openAI;
    const google = direct("google") && gemini;
    const gatewayOptions = params.providerOptions?.gateway;
    // Explicit routing/fallback overrides can send the request to an adapter whose media shape is unknown.
    const fixedGateway = gateway && !gatewayOptions?.models && !gatewayOptions?.order &&
        ((id.startsWith("anthropic/") && claude) || (id.startsWith("openai/") && openAI) || (id.startsWith("google/") && gemini));
    const supports = (type) => {
        if (type === "application/pdf")
            return anthropic || responses || google ||
                (fixedGateway && (id.startsWith("anthropic/") || id.startsWith("google/")));
        if (type === "image/gif")
            return anthropic || chat || responses || (fixedGateway && id.startsWith("anthropic/"));
        if (chatgpt)
            return /^image\/(png|jpeg)$/.test(type);
        return /^image\/(png|jpeg|webp)$/.test(type) && (anthropic || responses || chat || google || fixedGateway);
    };
    const anthropicRoute = anthropic || (fixedGateway && id.startsWith("anthropic/"));
    const openAIRoute = responses || chatgpt || route === "openai.chat" || (fixedGateway && id.startsWith("openai/"));
    const googleRoute = google || (fixedGateway && id.startsWith("google/"));
    return {
        supports,
        nested: anthropic || responses || chatgpt,
        encodedLimit: (anthropicRoute ? 128 : openAIRoute ? 512 : googleRoute ? 100 : Infinity) * 1_000_000,
        pdfLimit: (responses || googleRoute ? 50 : Infinity) * 1_000_000,
        imageLimit: anthropicRoute ? (claude1M ? 600 : 100) : Infinity,
    };
}
function hasReferences(message) {
    if (message.role === "system")
        return false;
    return message.content.some((part) => toolMediaHandle(part) !== undefined ||
        (part.type === "tool-result" && part.output.type === "content" && part.output.value.some((entry) => toolMediaHandle(entry) !== undefined)));
}
const note = (part, why) => ({ type: "text", text: `${artifactLabel(part)} ${why}` });
export function toolMediaMiddleware(storage) {
    const mediaRequests = new WeakSet();
    return {
        specificationVersion: "v4",
        async wrapGenerate({ doGenerate, params }) {
            if (!mediaRequests.has(params))
                return await doGenerate();
            const { request: _request, response, ...result } = await doGenerate();
            return { ...result, response: response && { id: response.id, modelId: response.modelId, timestamp: response.timestamp } };
        },
        async wrapStream({ doStream, params }) {
            if (!mediaRequests.has(params))
                return await doStream();
            const { request: _request, response: _response, stream, ...result } = await doStream();
            return { ...result, stream: stream.pipeThrough(new TransformStream({
                    transform(part, controller) {
                        // The Temporal model activity publishes each chunk as JSON. An error may
                        // carry the hydrated request body in its enumerable diagnostics.
                        if (part.type === "error")
                            controller.error(part.error);
                        else if (part.type !== "raw")
                            controller.enqueue(part);
                    },
                })) };
        },
        async transformParams(input) {
            const { params } = input;
            if (!params.prompt.some(hasReferences))
                return params;
            const activity = storage ? Context.current() : (() => { try {
                return Context.current();
            }
            catch {
                return undefined;
            } })();
            const target = storage && activity ? await toolArtifactTarget(storage, activity, 0) : undefined;
            const policy = mediaPolicy(input);
            const files = [];
            let existingImages = 0;
            for (const message of params.prompt) {
                if (message.role === "system")
                    continue;
                for (const part of message.content) {
                    if (part.type === "file") {
                        if (toolMediaHandle(part) !== undefined)
                            files.push(part);
                        else if (message.role === "user" && part.mediaType.toLowerCase().startsWith("image/"))
                            existingImages += 1;
                    }
                    if (part.type !== "tool-result" || part.output.type !== "content")
                        continue;
                    for (const entry of part.output.value) {
                        if (entry.type !== "file")
                            continue;
                        if (toolMediaHandle(entry) !== undefined)
                            files.push(entry);
                        else if (entry.mediaType.toLowerCase().startsWith("image/"))
                            existingImages += 1;
                    }
                }
            }
            const resolved = new Map();
            let encodedBytes = 0;
            let pdfBytes = 0;
            let images = existingImages;
            let limitReached = false;
            const hydrate = async (part) => {
                if (!policy.supports(part.mediaType))
                    return note(part, "is unavailable on this model route.");
                const overBudget = () => note(part, "exceeded the model's media budget.");
                if (limitReached)
                    return overBudget();
                const isImage = part.mediaType.toLowerCase().startsWith("image/");
                if (isImage && images + 1 > policy.imageLimit)
                    return overBudget();
                const warnHydration = (reason) => {
                    const execution = activity?.info.workflowExecution;
                    activity?.log.warn("teve could not hydrate a tool artifact; verify all workers share one ToolArtifactStore and the lease has not expired", {
                        reason,
                        mediaType: part.mediaType,
                        ...(execution !== undefined && { workflowId: execution.workflowId, runId: execution.runId }),
                    });
                };
                try {
                    if (!target) {
                        warnHydration("no-store");
                        return note(part, "is missing or has expired.");
                    }
                    const object = await readToolArtifact(target.store, target.scope, toolMediaHandle(part));
                    if (!object || object.descriptor.kind !== "media" || object.descriptor.mediaType !== part.mediaType ||
                        object.descriptor.filename !== part.filename) {
                        warnHydration("missing-or-expired");
                        return note(part, "is missing or has expired.");
                    }
                    const size = object.bytes.byteLength;
                    const encoded = 4 * Math.ceil(size / 3);
                    const pdf = part.mediaType === "application/pdf" ? size : 0;
                    if (encodedBytes + encoded > policy.encodedLimit || pdfBytes + pdf > policy.pdfLimit) {
                        limitReached = true;
                        return overBudget();
                    }
                    encodedBytes += encoded;
                    pdfBytes += pdf;
                    if (isImage)
                        images += 1;
                    return { ...part, data: { type: "data", data: object.bytes } };
                }
                catch {
                    warnHydration("store-error");
                    return note(part, "could not be read from the artifact store.");
                }
            };
            for (const part of files.reverse()) {
                const occurrences = resolved.get(part) ?? [];
                occurrences.push(await hydrate(part));
                resolved.set(part, occurrences);
            }
            const prompt = [];
            let following = [];
            const flush = () => {
                if (following.length > 0) {
                    prompt.push({ role: "user", content: [{ type: "text", text: "Files returned by the preceding tools:" }, ...following] });
                    following = [];
                }
            };
            for (const message of params.prompt) {
                if (message.role !== "tool")
                    flush();
                if (message.role === "user") {
                    const content = message.content.map((part) => part.type === "file" ? resolved.get(part)?.pop() ?? part : part);
                    prompt.push({ ...message, content });
                }
                else if (message.role === "tool" || message.role === "assistant") {
                    const content = [];
                    for (const part of message.content) {
                        if (part.type !== "tool-result" || part.output.type !== "content" ||
                            !part.output.value.some((entry) => entry.type === "file" && resolved.has(entry))) {
                            content.push(part);
                            continue;
                        }
                        const value = [];
                        for (const entry of part.output.value) {
                            if (entry.type !== "file" || toolMediaHandle(entry) === undefined) {
                                value.push(entry);
                                continue;
                            }
                            const hydrated = resolved.get(entry)?.pop() ?? entry;
                            if (hydrated.type === "file" && !policy.nested) {
                                following.push(hydrated);
                                value.push(note(entry, "follows this tool result."));
                            }
                            else
                                value.push(hydrated);
                        }
                        const output = !policy.nested && value.every((part) => part.type === "text")
                            ? { type: "text", value: value.map(({ text }) => text).join("\n") }
                            : { ...part.output, value };
                        content.push({ ...part, output });
                    }
                    prompt.push({ ...message, content });
                }
                else
                    prompt.push(message);
            }
            flush();
            // Never allow an internal reference through a role or content form we did not recognize.
            if (prompt.some(hasReferences))
                throw new Error("An internal tool artifact reference could not be resolved.");
            const transformed = { ...params, prompt };
            mediaRequests.add(transformed);
            return transformed;
        },
    };
}
