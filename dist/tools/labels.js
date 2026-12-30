export function toolLabels(definition, input, safe = () => true, current) {
    const project = (phase, output) => {
        const labels = definition.label;
        const callback = labels && labels[phase];
        if (!callback)
            return;
        const value = Reflect.apply(callback, undefined, [structuredClone(input), structuredClone(output)]);
        if (typeof value !== "string") {
            void Promise.resolve(value).catch(() => undefined);
            return;
        }
        if (!safe(value))
            return;
        const normalized = value.replace(/\p{Cc}/gu, " ").replace(/\s+/g, " ").trim();
        if (normalized && safe(normalized))
            current = normalized.slice(0, 500);
    };
    return (phase, output) => {
        try {
            project(phase, output);
        }
        catch { }
        return current && safe(current) ? current : undefined;
    };
}
