export const WARN_ONCE = Symbol.for("eve.toolModelOutput.warnOnce");
export const CALL_SANDBOX = Symbol.for("eve.toolModelOutput.callSandbox");
export function getCallSandbox(context) {
    const reader = context[CALL_SANDBOX];
    return reader === undefined ? context.getSandbox() : reader();
}
export function defaultToolModelOutput(output) {
    return typeof output === "string"
        ? { type: "text", value: output }
        : { type: "json", value: output ?? null };
}
