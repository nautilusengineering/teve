import { isObject } from "./vendor/eve/shared/guards.js";
const MAX_EMPTY_RESPONSE_RETRIES = 3;
const MAX_TRANSIENT_RETRIES = 4;
const MAX_CAP_REPAIRS = 2;
const MAX_RETRY_DELAY_MS = 30_000;
export const MAX_MODEL_STREAM_ATTEMPTS = 1 + MAX_TRANSIENT_RETRIES + MAX_EMPTY_RESPONSE_RETRIES + 1 + 1 + MAX_CAP_REPAIRS + 1;
export const MODEL_RECOVERY_STATE = "teve.model-recovery";
export function nextModelRetry(state, reason) {
    if (state.calls >= MAX_MODEL_STREAM_ATTEMPTS)
        return;
    switch (reason.kind) {
        case "empty":
            if (state.emptyRetries >= MAX_EMPTY_RESPONSE_RETRIES ||
                (reason.nudge.reason === "length" && state.nudge?.reason === "length"))
                return;
            return { ...state, emptyRetries: state.emptyRetries + 1, nudge: reason.nudge };
        case "transient":
            if (state.transientRetries >= MAX_TRANSIENT_RETRIES ||
                (reason.stall && state.stallRetried) || (reason.gatewayTimeout && state.gatewayTimeoutRetried))
                return;
            return {
                ...state,
                transientRetries: state.transientRetries + 1,
                ...(reason.stall && { stallRetried: true }),
                ...(reason.gatewayTimeout && { gatewayTimeoutRetried: true }),
            };
        case "image":
            return state.imageStripped ? undefined : { ...state, imageStripped: true };
        case "search":
            return state.adjustment?.disabledSearch || state.nudge !== undefined ? undefined
                : { ...state, adjustment: { ...state.adjustment, disabledSearch: true } };
        case "cap":
            if ((state.capRepairs ?? 0) >= MAX_CAP_REPAIRS)
                return;
            return {
                ...state, capRepairs: (state.capRepairs ?? 0) + 1,
                adjustment: { ...state.adjustment, maxOutputTokens: reason.maxOutputTokens },
            };
    }
}
export function readModelRetryState(checkpoint, attempt) {
    if (!isObject(checkpoint) || checkpoint.attempt !== attempt || !isObject(checkpoint.state))
        return;
    return { state: checkpoint.state, reset: checkpoint.reset !== false };
}
export function afterLostModelAttempt(lastHeartbeat, initial) {
    const last = isObject(lastHeartbeat) ? lastHeartbeat : {};
    if (last.providerTool === true)
        return;
    const entered = isObject(last.state) ? last.state
        : initial ?? { calls: 0, emptyRetries: 0, transientRetries: 0 };
    const state = nextModelRetry({ ...entered, calls: entered.calls + 1 }, { kind: "transient" });
    return state && { state, reset: true };
}
export function retryDetails(state) {
    return { kind: MODEL_RECOVERY_STATE, state };
}
export function readRetryDetails(details) {
    const value = details?.find((entry) => isObject(entry) && entry.kind === MODEL_RECOVERY_STATE);
    return isObject(value) && value.kind === MODEL_RECOVERY_STATE && isObject(value.state)
        ? value.state
        : undefined;
}
function* errorChain(error) {
    for (let depth = 0; depth < 8 && isObject(error); depth++, error = error.cause)
        yield error;
}
const retryableStatus = (status) => status === 408 || status === 409 || status === 425 || status === 429 ||
    (typeof status === "number" && status >= 500 && status <= 599);
export function transientModelError(error) {
    const causes = [...errorChain(error)];
    if (causes.some(({ statusCode, status }) => [401, 403].includes(Number(statusCode ?? status))))
        return;
    for (const cause of causes) {
        if (cause.type === "ModelStreamStalledError" || cause.name === "ModelStreamStalledError") {
            return { kind: "transient", stall: true };
        }
        if (cause.code === "gateway_stream_timeout")
            return { kind: "transient", gatewayTimeout: true };
        const data = cause.data;
        const attempts = data?.providerMetadata?.gateway?.routing?.modelAttempts;
        if (Array.isArray(attempts) && attempts.slice(0, 8).some((attempt) => isObject(attempt) && Array.isArray(attempt.providerAttempts) &&
            attempt.providerAttempts.slice(0, 8).some((provider) => isObject(provider) && retryableStatus(provider.statusCode))))
            return { kind: "transient" };
    }
    for (const cause of causes) {
        if (cause.isRetryable === true || retryableStatus(cause.statusCode ?? cause.status) ||
            (typeof cause.code === "string" && /^(?:ECONNRESET|ECONNREFUSED|EPIPE|ETIMEDOUT|EAI_AGAIN|ENETUNREACH|UND_ERR_)/.test(cause.code)) ||
            (typeof cause.message === "string" &&
                /^(?:fetch failed|socket hang up|terminated|overloaded|connection reset|the connection reset\.|temporarily unavailable)$/i.test(cause.message.trim()))) {
            return { kind: "transient" };
        }
    }
}
export function modelRetryDelay(error, transientRetries) {
    const backoff = 500 * 2 ** (transientRetries - 1) + Math.floor(Math.random() * 250);
    for (const cause of errorChain(error)) {
        if (!isObject(cause.responseHeaders))
            continue;
        let secondsOrDate;
        for (const [key, raw] of Object.entries(cause.responseHeaders)) {
            if (typeof raw !== "string")
                continue;
            const value = raw.trim();
            const number = value === "" ? Number.NaN : Number(value);
            if (key.toLowerCase() === "retry-after-ms" && Number.isFinite(number) && number > 0) {
                return Math.min(MAX_RETRY_DELAY_MS, Math.max(backoff, Math.ceil(number)));
            }
            if (key.toLowerCase() === "retry-after" && secondsOrDate === undefined) {
                const delay = Number.isFinite(number)
                    ? Math.ceil(number * 1_000)
                    : Date.parse(value) - Date.now();
                if (Number.isFinite(delay) && delay > 0)
                    secondsOrDate = delay;
            }
        }
        if (secondsOrDate !== undefined)
            return Math.min(MAX_RETRY_DELAY_MS, Math.max(backoff, secondsOrDate));
    }
    return Math.min(MAX_RETRY_DELAY_MS, backoff);
}
