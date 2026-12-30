export function taskFact(event, scope) {
    switch (event.type) {
        case "task.started": {
            const { taskId, name, kind, startedBy } = event;
            return { type: event.type, scope, data: { taskId, name, kind, startedBy } };
        }
        case "call.started":
            if (event.taskId === undefined)
                return undefined;
            return { type: event.type, scope, data: { callId: event.callId, taskId: event.taskId, ...("clearedBy" in event && { clearedBy: event.clearedBy }) } };
        case "child.opened": {
            const { sessionId, name, stream, owner } = event;
            return { type: event.type, scope, data: { sessionId, name, stream, owner } };
        }
        case "call.settled": {
            if (!("taskId" in event))
                return undefined;
            const { callId, outcome } = event;
            return {
                type: event.type, scope,
                data: {
                    callId, outcome,
                    ...(outcome === "completed" && ("outputOf" in event ? { outputOf: event.outputOf } : { output: event.output })),
                    ...(outcome === "completed" && "label" in event && event.label !== undefined && { label: event.label }),
                    ...(outcome === "failed" && { error: { code: "TASK_CALL_FAILED", message: event.error } }),
                },
            };
        }
        case "task.ended": {
            const { taskId, outcome } = event;
            return {
                type: event.type, scope,
                data: {
                    taskId, outcome,
                    ...(outcome === "cancelled" && { reason: event.reason }),
                    ...(outcome === "failed" && { error: { code: "TASK_FAILED", message: event.error } }),
                },
            };
        }
        default:
            return undefined;
    }
}
