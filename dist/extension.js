const MOUNT = Symbol.for("eve.mounted-extension");
export function defineExtension(options) {
    const schema = options?.config;
    let config = {};
    let mounted = false;
    const handle = (values) => {
        if (mounted)
            throw new Error("Call an extension once per mount file.");
        if (schema) {
            const result = schema["~standard"].validate(values);
            if (result instanceof Promise) {
                void result.catch(() => undefined);
                throw new Error("Extension config must validate synchronously.");
            }
            if (result.issues) {
                const paths = result.issues.map(({ path }) => path?.map((part) => String(typeof part === "object" ? part.key : part)).join(".") || "config");
                throw new Error(`Invalid extension config. Check ${paths.join(", ")}.`);
            }
            config = result.value;
        }
        else if (values !== undefined) {
            throw new Error("This extension takes no configuration. Re-export its default export.");
        }
        mounted = true;
        return { [MOUNT]: true };
    };
    return Object.defineProperties(handle, {
        config: { get() {
                if (schema && !mounted)
                    throw new Error("Configure the extension in its mount file before reading extension.config.");
                return config;
            } },
        schema: { value: schema },
        [Symbol.for("teve.extension")]: { value: true },
    });
}
