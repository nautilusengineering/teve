import type { VercelSandboxCreateParams } from "./vercel-create-sdk.js";
import type { VercelCreateOptions, VercelSandbox } from "./vercel-sdk-types.js";
import type { VercelSandboxNetworkPolicyOptions } from "../../../public/sandbox/vercel.js";
import type { SandboxNetworkPolicy } from "../../../shared/sandbox-network-policy.js";
export declare function ensureVercelSandboxBaseRuntime(sandbox: VercelSandbox): Promise<void>;
export declare function applyInitialVercelNetworkPolicy(sandbox: VercelSandbox, networkPolicy: VercelCreateOptions["networkPolicy"]): Promise<void>;
export declare function withBaseSetupNetworkPolicy(createOptions: VercelSandboxCreateParams): VercelSandboxCreateParams;
export declare function createVercelNetworkPolicySetter(sandbox: VercelSandbox): (policy: SandboxNetworkPolicy, options?: VercelSandboxNetworkPolicyOptions) => Promise<void>;
export declare function toVercelNetworkPolicy(policy: SandboxNetworkPolicy): NonNullable<VercelCreateOptions["networkPolicy"]>;
