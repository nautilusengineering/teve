import { isObject } from "./vendor/eve/shared/guards.js";
export const MODEL_CONTEXT_OVERFLOW = "ModelContextOverflow";
const contextLimit = /prompt is too long|exceed context limit|input is too long|maximum context length|exceeds the context window|input token count.*exceeds the maximum/i;
function providerBody(body) {
    if (typeof body !== "string" || body.length > 65_536)
        return undefined;
    try {
        return JSON.parse(body);
    }
    catch {
        return undefined;
    }
}
export function isContextOverflow(error) {
    for (let depth = 0; depth < 8 && isObject(error); depth++) {
        const rejected = error.statusCode === 400 || error.statusCode === 413;
        for (const body of [error, error.data, providerBody(error.responseBody)]) {
            if (!isObject(body))
                continue;
            for (const detail of [body, body.error, isObject(body.response) ? body.response.error : undefined]) {
                if (!isObject(detail))
                    continue;
                if (detail.code === "context_length_exceeded")
                    return true;
                if (rejected && typeof detail.message === "string" && contextLimit.test(detail.message.slice(0, 4096)))
                    return true;
            }
        }
        error = error.cause;
    }
    return false;
}
