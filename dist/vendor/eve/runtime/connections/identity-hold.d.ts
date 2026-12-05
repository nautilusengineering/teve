import { type AlsContext } from "../../../../sandbox/shims/context.js";
export declare function withModelCall<T>(fn: () => T): T;
export declare function steeredModelCall(ctx?: AlsContext | undefined): boolean;
export declare function turnSteeredMessage(subject: string): string;
export declare function holdCallerIdentity(connectionName: string, ctx?: AlsContext, subject?: string): void;
