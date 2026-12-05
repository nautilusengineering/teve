const millis = (seconds) => (typeof seconds === "number" ? seconds * 1000 : undefined);
/** The windows of a `rate_limit_event`. Claude Code sends every window that it knows, or only the window that changed. */
export function limitWindows(info) {
    const windows = {};
    const add = (name, window) => {
        windows[name] = {
            ...(typeof window.utilization === "number" && { utilization: window.utilization }),
            ...(millis(window.resetsAt) !== undefined && { resetsAt: millis(window.resetsAt) }),
            ...(typeof window.status === "string" && { status: window.status }),
        };
    };
    for (const [name, window] of Object.entries(info.unifiedWindows ?? {}))
        add(name, window);
    if (info.rateLimitType !== undefined && windows[info.rateLimitType] === undefined) {
        add(info.rateLimitType, { utilization: info.utilization, resetsAt: info.resetsAt, status: info.status });
    }
    return windows;
}
