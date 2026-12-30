import type { SandboxSession } from "@nautilusengineering/teve/sandbox";
import { z } from "zod";
/**
 * Callback that merges credential header rules, keyed by host, into the consumer's own sandbox network policy.
 * Pass it as `broker` when firewall delivery should not replace the sandbox's network policy itself.
 */
export type CredentialPolicyBroker = (sandbox: SandboxSession, rules: Record<string, Record<string, string>>) => Promise<void>;
/**
 * Adds coding support to an agent: coding instructions for eve's file tools, the workspace's `AGENTS.md` or `CLAUDE.md` as project instructions, investigation and review skills, and sandbox tooling.
 * Set `vercel` to broker Connect-backed Vercel credentials into the sandbox before each turn.
 */
declare const _default: import("@nautilusengineering/teve/extension").ExtensionHandle<z.ZodObject<{
    vercel: z.ZodOptional<z.ZodObject<{
        connector: z.ZodString;
        delivery: z.ZodDefault<z.ZodEnum<{
            command: "command";
            firewall: "firewall";
        }>>;
    }, z.core.$strip>>;
    broker: z.ZodOptional<z.ZodCustom<CredentialPolicyBroker, CredentialPolicyBroker>>;
}, z.core.$strict>>;
export default _default;
