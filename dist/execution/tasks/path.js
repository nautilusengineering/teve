import { taskWorkflowId } from "../../types.js";
import { createEveSubagentStreamRoutePath } from "../../vendor/eve/protocol/routes.js";
export function childStreamPath(parent, callId, childId) {
    return createEveSubagentStreamRoutePath({ parentSessionId: parent, callId, childSessionId: childId });
}
export function validChildBinding(binding, workflowId) {
    return binding.version === 1 && binding.workflowId === workflowId &&
        workflowId === taskWorkflowId(binding.parentRunId, binding.childId);
}
