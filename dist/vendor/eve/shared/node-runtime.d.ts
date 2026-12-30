import type * as AsyncHooks from "node:async_hooks";
import type * as NodeCrypto from "node:crypto";
import type * as NodeModule from "node:module";
interface OptionalNodeBuiltins {
    readonly "node:async_hooks": typeof AsyncHooks;
    readonly "node:crypto": typeof NodeCrypto;
    readonly "node:module": typeof NodeModule;
}
export declare const nodeBuffer: typeof Buffer | undefined;
export declare function readEnv(name: string): string | undefined;
export declare function nodeCwd(): string | undefined;
export declare function nodeBuiltin<const Id extends keyof OptionalNodeBuiltins>(id: Id): OptionalNodeBuiltins[Id] | undefined;
export declare function requireEveInternal<T>(subpath: string, callerUrl: string, feature: string): T;
export {};
