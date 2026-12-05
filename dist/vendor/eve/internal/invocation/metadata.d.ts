import type { RunInput, SessionAuthContext } from "../../../../channels/shims/channel.js";
import { INVOCATION_OWNER_ATTRIBUTE, INVOCATION_TOKEN_ATTRIBUTE } from "./attributes.js";
export { INVOCATION_OWNER_ATTRIBUTE, INVOCATION_TOKEN_ATTRIBUTE };
type ExternalInvocationMetadata = NonNullable<RunInput["externalInvocation"]>;
export declare function invocationOwnerKey(auth: SessionAuthContext | null): string;
export declare function buildInvocationAttributes(metadata: ExternalInvocationMetadata): Readonly<Record<string, string>>;
