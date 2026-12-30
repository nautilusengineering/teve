import { Context } from "@temporalio/activity";
import { ApplicationFailure, WorkflowNotFoundError } from "@temporalio/client";
import { SESSION_WORKFLOW } from "../types.js";
import { isInternalAgent, requireNativeTasks } from "./discovery.js";
import { allowsRemote, routeId } from "./definition.js";
import { validChildBinding } from "../execution/tasks/path.js";
import { sameChild, taskOwner } from "../execution/tasks/table.js";
import { CHILD_ADMIT, CHILD_CLOSE, CHILD_PARENT_STEERING_QUERY } from "../execution/tasks/types.js";
const MEMO = "teve.task.binding";
export function delegatedActivities(registry, checkedOffering) {
    return {
        async admitChild(agent, admission, request) {
            const { client, info } = Context.current();
            const { binding, sequence } = admission;
            if (binding.parent.sessionId !== info.workflowExecution?.workflowId || !isInternalAgent(agent) ||
                !validChildBinding(binding, binding.workflowId)) {
                throw ApplicationFailure.nonRetryable("Invalid delegated session binding.");
            }
            const parent = request.offering === undefined ? registry.get(request.agent) : await checkedOffering(request);
            const program = parent.manifest.tools.find(({ name, workflow, program }) => request.tool === name && workflow === "program" && program?.version === 1);
            const target = parent.manifest.tasks?.targets.find((candidate) => candidate.agent === agent &&
                (program !== undefined || (candidate.exposed && candidate.name === request.tool)));
            if (!target || target.remoteHttp || target.route !== binding.route || target.specialistModel !== binding.specialistModel ||
                (parent.manifest.tasks?.dynamic && (!request.offering ||
                    taskOwner(request.turn?.auth ?? null) !== taskOwner(admission.auth)))) {
                throw ApplicationFailure.nonRetryable("This subagent is no longer available.");
            }
            requireNativeTasks(parent.manifest.harness);
            const route = parent.remoteAgents?.get(agent);
            if (route) {
                if (routeId(route) !== binding.route || !allowsRemote(route, admission.auth)) {
                    throw ApplicationFailure.nonRetryable("This remote subagent is unavailable.");
                }
            }
            else {
                if (binding.route !== undefined)
                    throw ApplicationFailure.nonRetryable("This remote subagent is unavailable.");
                requireNativeTasks(registry.get(agent).manifest.harness);
            }
            const handle = client.workflow.getHandle(binding.workflowId);
            try {
                if (sequence === 1) {
                    await client.workflow.signalWithStart(SESSION_WORKFLOW, {
                        workflowId: binding.workflowId,
                        taskQueue: route?.taskQueue ?? info.taskQueue,
                        args: [{ agent: route?.agent ?? agent, child: binding }],
                        signal: CHILD_ADMIT,
                        signalArgs: [admission],
                        memo: { [MEMO]: binding },
                        workflowIdConflictPolicy: "USE_EXISTING",
                        workflowIdReusePolicy: "REJECT_DUPLICATE",
                        ...(admission.live?.sessionDeadlines === undefined && { workflowExecutionTimeout: "24 hours" }),
                    });
                }
                else {
                    await handle.signal(CHILD_ADMIT, admission);
                }
            }
            catch (error) {
                if (sequence !== 1)
                    throw error;
                // A start can have reached Temporal after the RPC lost its response. Send the same sequence again.
                const execution = await handle.describe().catch(() => undefined);
                const recorded = execution?.memo?.[MEMO];
                if (recorded === undefined || !sameChild(recorded, binding))
                    throw error;
                await handle.signal(CHILD_ADMIT, admission);
            }
        },
        async readParentSteering(call, after) {
            const { client, info } = Context.current();
            if (info.workflowExecution?.workflowId !== call.binding.workflowId) {
                throw ApplicationFailure.nonRetryable("Invalid delegated session binding.");
            }
            const steering = await client.workflow.getHandle(call.binding.parent.sessionId)
                .query(CHILD_PARENT_STEERING_QUERY, call, after);
            if (steering === undefined)
                throw ApplicationFailure.nonRetryable("The delegating turn has ended.");
            return steering;
        },
        async closeChild(binding) {
            const { client, info } = Context.current();
            if (binding.parent.sessionId !== info.workflowExecution?.workflowId) {
                throw ApplicationFailure.nonRetryable("Invalid delegated session binding.");
            }
            await client.workflow.getHandle(binding.workflowId).signal(CHILD_CLOSE, binding).catch((error) => {
                if (!(error instanceof WorkflowNotFoundError))
                    throw error;
            });
        },
    };
}
