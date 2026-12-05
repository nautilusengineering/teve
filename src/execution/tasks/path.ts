import { taskWorkflowId } from "../../types.js";
import { createEveSubagentStreamRoutePath } from "../../vendor/eve/protocol/routes.js";
import type { ChildBinding } from "./types.js";

export function childStreamPath(parent: string, callId: string, childId: string): string {
  return createEveSubagentStreamRoutePath({ parentSessionId: parent, callId, childSessionId: childId });
}

export function validChildBinding(binding: ChildBinding, workflowId: string): boolean {
  return binding.version === 1 && binding.workflowId === workflowId &&
    workflowId === taskWorkflowId(binding.parentRunId, binding.childId);
}
