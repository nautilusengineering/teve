import type { StandardSchemaV1 } from "@standard-schema/spec";
declare const MOUNT: unique symbol;
export interface MountedExtension {
    readonly [MOUNT]: true;
}
export interface ExtensionHandle<Input, Output> {
    (...args: [Input] extends [void] ? [] : [values: Input]): MountedExtension;
    readonly config: Output;
}
export declare function defineExtension(): ExtensionHandle<void, Record<string, never>>;
export declare function defineExtension<Input, Output>(options: {
    config: StandardSchemaV1<Input, Output>;
}): ExtensionHandle<Input, Output>;
export {};
