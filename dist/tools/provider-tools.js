import { ApplicationFailure } from "@temporalio/common";
import { gateway } from "ai";
import { WEB_SEARCH_TOOL_ID } from "./provider-tool-id.js";
async function providerSearch(model, selection) {
    const route = model.provider.toLowerCase();
    const modelId = model.modelId.toLowerCase();
    const isGateway = route.split(".")[0] === "gateway";
    const vendor = isGateway ? modelId.split("/")[0] : route.split(".")[0];
    let native;
    if (vendor === "openai" && (isGateway || route === "openai.responses"))
        native = "openai";
    if (vendor === "anthropic")
        native = "anthropic";
    if (vendor === "google" && !/(^|\/)gemini-(?:[12](?:[.-]|$)|pro(?:-vision)?$|robotics-er-1\.5(?:[.-]|$))/i.test(modelId))
        native = "google";
    const backend = isGateway
        ? selection.provider === "native" ? native ?? selection.fallback : selection.provider
        : native;
    switch (backend) {
        case "anthropic": return (await import("@ai-sdk/anthropic")).anthropic.tools.webSearch_20250305();
        case "openai": return (await import("@ai-sdk/openai")).openai.tools.webSearch({});
        case "google": return (await import("@ai-sdk/google")).google.tools.googleSearch({});
        case "exa": return gateway.tools.exaSearch({ contents: { highlights: { maxCharacters: 1_000 } }, numResults: 10 });
        case "parallel": return gateway.tools.parallelSearch();
        case "browserbase": return gateway.tools.browserbaseSearch();
        case "tako": return gateway.tools.takoSearch();
    }
}
async function withSearch(model, params) {
    const requested = params.tools?.find((tool) => tool.type === "provider" && tool.id === WEB_SEARCH_TOOL_ID);
    if (!requested)
        return undefined;
    const search = await providerSearch(model, requested.args);
    const tools = params.tools?.filter((tool) => tool !== requested);
    const toolChoice = params.toolChoice?.type === "tool" && params.toolChoice.toolName === requested.name
        ? { type: "auto" } : params.toolChoice;
    const without = { ...params, tools, toolChoice };
    if (!search)
        return { without };
    return {
        without,
        with: {
            ...params,
            tools: params.tools?.map((tool) => tool === requested ? {
                type: "provider",
                name: requested.name,
                id: search.id,
                args: search.args,
            } : tool),
        },
    };
}
const searchTypes = new Set([
    "web_search", "web_search_20250305", "web_search_call.action.sources",
    "google_search", "parallel_search", "exa_search", "browserbase_search", "tako_search",
]);
const rejectedTypes = [
    /tool type ['"]([\w.-]+)['"] is not supported/i,
    /input tag ['"]([\w.-]+)['"] found using ['"]type['"] does not match/i,
    /invalid value: ['"]([\w.-]+)['"]/i,
];
const rejectsSearchInText = (text) => /web search is not supported for this request/i.test(text) ||
    rejectedTypes.some((pattern) => searchTypes.has(pattern.exec(text)?.[1]?.toLowerCase() ?? ""));
function searchRejected(error) {
    const seen = new Set();
    const matchesData = (value, depth) => {
        if (typeof value === "string")
            return rejectsSearchInText(value);
        if (typeof value !== "object" || value === null || depth > 10 || seen.has(value))
            return false;
        seen.add(value);
        return Object.values(value).some((entry) => matchesData(entry, depth + 1));
    };
    for (let current = error; current !== null && current !== undefined;) {
        if (typeof current === "string")
            return rejectsSearchInText(current);
        if (typeof current !== "object" || seen.has(current))
            return false;
        seen.add(current);
        const { message, cause, data, responseBody, error } = current;
        let body = responseBody;
        if (typeof responseBody === "string") {
            try {
                body = JSON.parse(responseBody);
            }
            catch {
            }
        }
        if ([message, data, body, error].some((value) => matchesData(value, 0)))
            return true;
        current = cause;
    }
    return false;
}
const searchFailure = () => ApplicationFailure.nonRetryable("The model provider rejected web search after it began streaming.", "ProviderWebSearchRejected");
function replayStream(reader, prefix, reject, failure) {
    return new ReadableStream({
        start(controller) {
            for (const part of prefix)
                controller.enqueue(part);
        },
        async pull(controller) {
            try {
                const next = await reader.read();
                if (next.done) {
                    reader.releaseLock();
                    controller.close();
                    return;
                }
                if (next.value.type === "error" && reject(next.value.error))
                    throw next.value.error;
                controller.enqueue(next.value);
            }
            catch (error) {
                await reader.cancel().catch(() => undefined);
                reader.releaseLock();
                controller.error(failure(error));
            }
        },
        async cancel(reason) {
            try {
                await reader.cancel(reason);
            }
            finally {
                reader.releaseLock();
            }
        },
    });
}
async function streamWithSearch(result) {
    const reader = result.stream.getReader();
    const prefix = [];
    try {
        while (prefix.length < 32) {
            const next = await reader.read();
            if (next.done)
                break;
            const part = next.value;
            if (part.type === "error" && searchRejected(part.error))
                throw part.error;
            prefix.push(part);
            if (part.type !== "stream-start" && part.type !== "response-metadata" &&
                part.type !== "text-start" && part.type !== "reasoning-start" && part.type !== "raw")
                break;
        }
    }
    catch (error) {
        await reader.cancel().catch(() => undefined);
        reader.releaseLock();
        throw error;
    }
    // Once the activity can publish content, an unsupported-tool error must stop
    // the stream without restarting the request and repeating that content.
    const stream = replayStream(reader, prefix, searchRejected, (error) => searchRejected(error) ? searchFailure() : error);
    return { ...result, stream };
}
export function providerToolMiddleware() {
    return {
        specificationVersion: "v4",
        async wrapStream({ model, params, doStream }) {
            const request = await withSearch(model, params);
            if (!request)
                return await doStream();
            if (!request.with)
                return await model.doStream(request.without);
            try {
                return await streamWithSearch(await model.doStream(request.with));
            }
            catch (error) {
                if (!searchRejected(error) || params.abortSignal?.aborted)
                    throw error;
                const result = await model.doStream(request.without);
                return {
                    ...result,
                    stream: replayStream(result.stream.getReader(), [], () => true, (reason) => {
                        if (reason instanceof Error)
                            return reason;
                        const message = reason !== null && typeof reason === "object" && "message" in reason
                            ? reason.message : reason;
                        return new Error(String(message), { cause: reason });
                    }),
                };
            }
        },
        async wrapGenerate({ model, params, doGenerate }) {
            const request = await withSearch(model, params);
            if (!request)
                return await doGenerate();
            if (!request.with)
                return await model.doGenerate(request.without);
            try {
                return await model.doGenerate(request.with);
            }
            catch (error) {
                if (!searchRejected(error) || params.abortSignal?.aborted)
                    throw error;
                return await model.doGenerate(request.without);
            }
        },
    };
}
