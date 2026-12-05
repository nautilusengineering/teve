export function resolvedPromptAnswer(resolution, options = []) {
    const decided = resolution.outcome === "accepted" || resolution.outcome === "declined";
    if (!decided)
        return "No longer needed";
    if (resolution.kind === "approval") {
        return resolution.outcome === "accepted" ? "Approved" : "Cancelled";
    }
    const { answer } = resolution;
    return options.find((option) => option.id === answer?.optionId)?.label ?? answer?.text;
}
export function resolvedPromptLabel(resolution, options = [], by) {
    const answer = resolvedPromptAnswer(resolution, options);
    const decided = resolution.outcome === "accepted" || resolution.outcome === "declined";
    const named = by === undefined || by === "" || !decided ? "" : ` by ${by}`;
    if (isAnswered(resolution)) {
        return answer === undefined ? `Answered${named}` : `Answered${named}: ${answer}`;
    }
    return answer === undefined ? "" : `${answer}${named}`;
}
export function responderName(names, resolution) {
    const id = resolution.responder?.id;
    return id === undefined ? undefined : names?.[id];
}
export function isAnswered(resolution) {
    return (resolution.kind !== "approval" &&
        (resolution.outcome === "accepted" || resolution.outcome === "declined"));
}
