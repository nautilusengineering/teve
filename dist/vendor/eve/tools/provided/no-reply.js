// Copied from vercel/eve@53cecd7e58f1, packages/eve/src/tools/provided/no-reply.ts.
// Copyright 2026 Vercel, Inc. Apache-2.0; see src/vendor/eve/LICENSE. teve changed the import paths.
import { defineTool } from "../../../../sandbox/shims/tools.js";
const NO_REPLY_TOOL_DESCRIPTION = "End your turn without sending a reply. Use this when nothing needs to be said, such as when a scheduled check finds nothing to report or an action you already took is the whole answer.";
/**
 * Defines the opt-in `no_reply` tool, which ends the turn without a reply.
 *
 * Export it from `agent/tools/no_reply.ts`:
 *
 * ```ts
 * import { noReply } from "eve/tools/no_reply";
 *
 * export default noReply;
 * ```
 *
 * A turn that ends with `no_reply` completes without a final message, so
 * channels and schedules post nothing. Only root sessions receive it.
 * A root session also accepts a model call returning no text with
 * `finishReason: "stop"` without retry. Delegated sessions still retry empty
 * replies and report a failure if recovery is exhausted.
 * This tool records an explicit choice to stay quiet and an optional reason
 * instead of relying on blank model output.
 */
export const noReply = frameworkTool(defineTool({
    availableInSubagents: false,
    description: NO_REPLY_TOOL_DESCRIPTION,
    endsTurn: true,
    execute: interactionOnly(() => "No reply was sent."),
    inputSchema: {
        type: "object",
        properties: {
            reason: {
                type: "string",
                description: "Why no reply is needed. Kept in the session history and traces; never sent.",
            },
        },
        additionalProperties: false,
    },
}));
import { frameworkTool, interactionOnly } from "../../../../sandbox/shims/tools.js";
