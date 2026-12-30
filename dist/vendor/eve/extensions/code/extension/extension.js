// Copied from vercel/eve@5f2d01710af1, packages/eve-code/extension/extension.ts.
// Copyright 2026 Vercel, Inc. Apache-2.0; see src/vendor/eve/LICENSE. teve changed the import paths.
import { defineExtension } from "@nautilusengineering/teve/extension";
import { z } from "zod";
const fn = () => z.custom((value) => typeof value === "function");
const delivery = z.enum(["firewall", "command"]).default("firewall");
function removedWorkerMessage(keys) {
    if (!keys.includes("worker"))
        return undefined;
    const others = keys.filter((key) => key !== "worker");
    const also = others.length === 0
        ? ""
        : ` Also unrecognized: ${others.map((key) => JSON.stringify(key)).join(", ")}.`;
    return `eve-code no longer ships a worker subagent; delegate with the built-in \`agent\` tool and remove the \`worker\` option.${also}`;
}
/**
 * Adds coding support to an agent: coding instructions for eve's file tools, the workspace's `AGENTS.md` or `CLAUDE.md` as project instructions, investigation and review skills, and sandbox tooling.
 * Set `vercel` to broker Connect-backed Vercel credentials into the sandbox before each turn.
 */
export default defineExtension({
    config: z.strictObject({
        vercel: z
            .object({
            connector: z.string().min(1),
            delivery,
        })
            .optional(),
        broker: fn().optional(),
    }, {
        error: (issue) => issue.code === "unrecognized_keys" ? removedWorkerMessage(issue.keys) : undefined,
    }),
});
