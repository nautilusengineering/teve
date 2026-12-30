/** Thrown when `history` passed to a send or create does not satisfy the seeding contract. */
export class InvalidSessionHistoryError extends Error {
    name = "InvalidSessionHistoryError";
}
