import type { StandardSchemaV1 } from "@standard-schema/spec";

const MOUNT = Symbol.for("eve.mounted-extension");

export interface MountedExtension {
  readonly [MOUNT]: true;
}

export interface ExtensionHandle<Input, Output> {
  (...args: [Input] extends [void] ? [] : [values: Input]): MountedExtension;
  readonly config: Output;
}

export function defineExtension(): ExtensionHandle<void, Record<string, never>>;
export function defineExtension<Input, Output>(options: {
  config: StandardSchemaV1<Input, Output>;
}): ExtensionHandle<Input, Output>;
export function defineExtension(options?: { config: StandardSchemaV1 }): ExtensionHandle<unknown, unknown> {
  const schema = options?.config;
  let config: unknown = {};
  let mounted = false;
  const handle = (values?: unknown) => {
    if (mounted) throw new Error("Call an extension once per mount file.");
    if (schema) {
      const result = schema["~standard"].validate(values);
      if (result instanceof Promise) {
        void result.catch(() => undefined);
        throw new Error("Extension config must validate synchronously.");
      }
      if (result.issues) {
        const paths = result.issues.map(({ path }) =>
          path?.map((part) => String(typeof part === "object" ? part.key : part)).join(".") || "config"
        );
        throw new Error(`Invalid extension config. Check ${paths.join(", ")}.`);
      }
      config = result.value;
    } else if (values !== undefined) {
      throw new Error("This extension takes no configuration. Re-export its default export.");
    }
    mounted = true;
    return { [MOUNT]: true as const };
  };
  return Object.defineProperties(handle, {
    config: { get() {
      if (schema && !mounted) throw new Error("Configure the extension in its mount file before reading extension.config.");
      return config;
    } },
    schema: { value: schema },
    [Symbol.for("teve.extension")]: { value: true },
  }) as ExtensionHandle<unknown, unknown>;
}
