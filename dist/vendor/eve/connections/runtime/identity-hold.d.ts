import { type AlsContext } from "../../../../sandbox/shims/context.js";
import { withModelCall } from "../../context/model-call-scope.js";
export { withModelCall };
export declare function turnSteered(ctx?: AlsContext | undefined): boolean;
export declare function steeredModelCall(ctx?: AlsContext): boolean;
export declare function turnSteeredMessage(subject: string): string;
export declare function holdCallerIdentity(connectionName: string, ctx?: AlsContext, subject?: string): void;
