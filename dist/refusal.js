import { ApplicationFailure } from "@temporalio/common";
export const MODEL_REFUSED = "The model refused to answer. What it refused stays in the conversation, so if it refuses again, start the conversation over.";
const refused = () => ApplicationFailure.nonRetryable(MODEL_REFUSED, "ModelRefused");
export function refusalMiddleware() {
    return {
        specificationVersion: "v4",
        async wrapStream({ doStream }) {
            const result = await doStream();
            // An `error` part would be retried by Temporal's AI SDK plugin. A failed stream is not.
            const stream = result.stream.pipeThrough(new TransformStream({
                transform(part, controller) {
                    if (part.type === "finish" && part.finishReason.unified === "content-filter")
                        controller.error(refused());
                    else
                        controller.enqueue(part);
                },
            }));
            return { ...result, stream };
        },
        async wrapGenerate({ doGenerate }) {
            const result = await doGenerate();
            if (result.finishReason.unified === "content-filter")
                throw refused();
            return result;
        },
    };
}
