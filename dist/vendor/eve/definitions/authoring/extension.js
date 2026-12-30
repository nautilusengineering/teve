import { attachExtensionSourceRoot, attachMountedExtensionConfig, readExtensionSourceRoot, } from "../../shared/extension-source.js";
/** Marker carried by the object an extension handle produces when called. */
const MOUNTED_EXTENSION = Symbol.for("eve.mounted-extension");
function validateConfig(schema, values) {
    if (schema === undefined) {
        return {};
    }
    const result = schema["~standard"].validate(values ?? {});
    if (result instanceof Promise) {
        throw new Error("Extension config must validate synchronously; the config schema uses async validation, which is not supported at mount.");
    }
    if (result.issues !== undefined) {
        const detail = result.issues
            .map((issue) => {
            const path = issue.path
                ?.map((segment) => String(typeof segment === "object" ? segment.key : segment))
                .join(".");
            return path !== undefined && path.length > 0 ? `${path}: ${issue.message}` : issue.message;
        })
            .join("; ");
        throw new Error(`Invalid extension config: ${detail}`);
    }
    return result.value;
}
export function defineExtension(options) {
    const schema = options?.config;
    let bound;
    const handle = ((values) => {
        bound = validateConfig(schema, values);
        const mounted = { [MOUNTED_EXTENSION]: true };
        attachExtensionSourceRoot(mounted, readExtensionSourceRoot(handle));
        attachMountedExtensionConfig(mounted, bound);
        return mounted;
    });
    Object.defineProperty(handle, Symbol.for("eve.extension-bind-validated"), {
        enumerable: false,
        value(validated) {
            bound = validated;
        },
    });
    Object.defineProperty(handle, "schema", { value: schema, enumerable: true });
    Object.defineProperty(handle, "config", {
        enumerable: true,
        get() {
            return bound ?? validateConfig(schema, {});
        },
    });
    return handle;
}
