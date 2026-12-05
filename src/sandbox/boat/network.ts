import type { SandboxNetworkPolicy } from "../../vendor/eve/shared/sandbox-network-policy.js";
import type { BoatNetworkPolicyRequest } from "./client.js";

/**
 * Either eve's provider-agnostic {@link SandboxNetworkPolicy} or Boat's native
 * {@link BoatNetworkPolicyRequest} (which adds `inbound` / `inboundAllow` and
 * `mode: "environment"`).
 */
export type BoatSandboxNetworkPolicy = SandboxNetworkPolicy | BoatNetworkPolicyRequest;

function isBoatNativePolicy(policy: BoatSandboxNetworkPolicy): policy is BoatNetworkPolicyRequest {
  if (typeof policy !== "object" || policy === null) return false;
  return (
    "mode" in policy ||
    "inbound" in policy ||
    "inboundAllow" in policy ||
    "inboundAllowAdd" in policy
  );
}

/** Converts the network policy to Boat's wire format and rejects rules Boat cannot enforce. */
export function toBoatNetworkPolicy(policy: BoatSandboxNetworkPolicy): BoatNetworkPolicyRequest {
  if (policy === "allow-all") {
    return { mode: "open" };
  }
  if (policy === "deny-all") {
    return { mode: "deny" };
  }
  if (isBoatNativePolicy(policy)) {
    const { mode, allow, inbound, inboundAllow, inboundAllowAdd } = policy;
    if (
      mode === undefined &&
      inbound === undefined &&
      inboundAllow === undefined &&
      inboundAllowAdd === undefined
    ) {
      throw new Error(
        'Boat network policy requires at least `mode` ("open" | "deny" | "allow" | "environment") or `inbound` ("open" | "boat-only").',
      );
    }
    return {
      ...(mode !== undefined && { mode }),
      ...(allow !== undefined && { allow: [...allow] }),
      ...(inbound !== undefined && { inbound }),
      ...(inboundAllow !== undefined && { inboundAllow: [...inboundAllow] }),
      ...(inboundAllowAdd !== undefined && { inboundAllowAdd: [...inboundAllowAdd] }),
    };
  }

  if (policy.subnets !== undefined) {
    throw new Error(
      "Boat sandbox networkPolicy does not support `subnets` rules. Use `allow` domains, `\"allow-all\"`, `\"deny-all\"`, or Boat's native `{ inbound, inboundAllow }` policy.",
    );
  }

  if (policy.allow === undefined) {
    throw new Error("Boat sandbox networkPolicy object must specify `allow`.");
  }

  if (Array.isArray(policy.allow)) {
    const domains = [...policy.allow];
    if (domains.length === 0) {
      return { mode: "deny" };
    }
    if (domains.includes("*")) {
      return { mode: "open" };
    }
    return { mode: "allow", allow: domains };
  }

  const domains: string[] = [];
  for (const [domain, rules] of Object.entries(policy.allow)) {
    if (rules.length > 0) {
      throw new Error(
        `Boat sandbox networkPolicy cannot enforce request transform or forwardURL rules on domain "${domain}". Only domain allow-lists, "allow-all", "deny-all", and Boat inbound policies are supported.`,
      );
    }
    domains.push(domain);
  }

  if (domains.length === 0) {
    return { mode: "deny" };
  }
  if (domains.includes("*")) {
    return { mode: "open" };
  }
  return { mode: "allow", allow: domains };
}
