export function mintClearance(callId, clearedBy) {
    return (clearedBy === undefined ? { callId } : { callId, clearedBy });
}
export function approvedClearance(view, callId) {
    const latest = Object.values(view.interactions)
        .filter((row) => row.request.kind === "approval" &&
        row.origin === undefined &&
        "callId" in row.subject &&
        row.subject.callId === callId)
        .sort((a, b) => a.introducedAt - b.introducedAt)
        .at(-1);
    if (latest?.status !== "settled" || latest.outcome !== "accepted")
        return undefined;
    return mintClearance(callId, { interactionId: latest.interactionId });
}
export function requireClearance(clearance, callId) {
    if (clearance.callId !== callId)
        throw new Error(`Call "${callId}" can't run on the clearance of call "${clearance.callId}".`);
}
