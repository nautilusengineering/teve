import type { SandboxNetworkPolicy } from "../../vendor/eve/shared/sandbox-network-policy.js";
import type { BoatNetworkPolicyRequest } from "./client.js";
/**
 * Either eve's provider-agnostic {@link SandboxNetworkPolicy} or Boat's native
 * {@link BoatNetworkPolicyRequest} (which adds `inbound` / `inboundAllow` and
 * `mode: "environment"`).
 */
export type BoatSandboxNetworkPolicy = SandboxNetworkPolicy | BoatNetworkPolicyRequest;
/** Converts the network policy to Boat's wire format and rejects rules Boat cannot enforce. */
export declare function toBoatNetworkPolicy(policy: BoatSandboxNetworkPolicy): BoatNetworkPolicyRequest;
