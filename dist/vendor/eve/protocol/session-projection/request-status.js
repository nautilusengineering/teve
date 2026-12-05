export function deliveryStatus(outcome, turn, session) {
    switch (outcome) {
        case undefined:
            return session === "failed" ? "failed" : "working";
        case "awaiting-input":
            return "awaiting-input";
        case "failed":
        case "refused":
            return "failed";
        case "ignored":
        case "applied":
            return "completed";
        case "handled":
            return turn === "cancelled" ? "cancelled" : turn === "failed" ? "failed" : "completed";
        default:
            return "failed";
    }
}
