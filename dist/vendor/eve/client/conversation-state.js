import { sessionTables } from "../protocol/session-projection/session-view.js";
export function agentToolTask(state, agent) {
    const task = agent.taskId === undefined ? undefined : sessionTables(state.view).tasks[agent.taskId];
    return task?.kind === "agent" ? task : undefined;
}
export function agentToolSession(state, task) {
    return Object.values(state.agents).findLast((agent) => agentToolTask(state, agent)?.taskId === task.taskId);
}
export function taskCalls(view, taskId) {
    return Object.values(sessionTables(view).calls).filter((call) => call.taskId === taskId);
}
/**
 * Returns the child activity a call caused, as this reader has seen it: each child session the
 * call sent work to, with its deliveries and the child turns that consumed them. See
 * {@link AgentCallActivity}.
 */
export function agentCallActivity(state, callId) {
    const sessions = Object.values(sessionTables(state.view).children).flatMap((child) => {
        const sent = child.deliveries ?? [];
        if (!sent.some((entry) => entry.callId === callId))
            return [];
        const callOf = new Map(sent.map((entry) => [entry.deliveryId, entry.callId]));
        const observation = state.agents[child.sessionId]?.observation;
        const tables = observation === undefined || observation.status === "not-followed"
            ? undefined
            : sessionTables(observation.conversation.view);
        const deliveries = sent.flatMap((entry) => {
            if (entry.callId !== callId)
                return [];
            const row = tables?.deliveries[entry.deliveryId];
            if (row === undefined)
                return [{ deliveryId: entry.deliveryId, status: "unseen" }];
            return [
                {
                    deliveryId: entry.deliveryId,
                    status: row.status,
                    ...(row.turnId !== undefined && { turnId: row.turnId }),
                    ...(row.outcome !== undefined && { outcome: row.outcome }),
                },
            ];
        });
        const read = new Set(deliveries.flatMap(({ turnId }) => (turnId === undefined ? [] : [turnId])));
        const turns = Object.values(tables?.turns ?? {})
            .filter((turn) => read.has(turn.turnId))
            .sort((a, b) => a.introducedAt - b.introducedAt)
            .map((turn) => ({
            turnId: turn.turnId,
            sharedWith: [
                ...new Set(Object.values(tables.deliveries).flatMap((row) => {
                    const other = row.turnId === turn.turnId ? callOf.get(row.deliveryId) : undefined;
                    return other === undefined || other === callId ? [] : [other];
                })),
            ],
        }));
        return [{ sessionId: child.sessionId, deliveries, turns }];
    });
    return sessions.length === 0 ? { status: "unlinked" } : { status: "linked", sessions };
}
