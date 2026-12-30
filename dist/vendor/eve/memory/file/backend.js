/** Raised when a document changed between read and conditional write. */
export class MemoryDocumentConflictError extends Error {
    key;
    constructor(key) {
        super(`Memory document "${key}" changed before it could be updated.`);
        this.name = "MemoryDocumentConflictError";
        this.key = key;
    }
    /** Narrows conflicts across bundle and workflow boundaries. */
    static is(error) {
        return (error instanceof MemoryDocumentConflictError ||
            (typeof error === "object" &&
                error !== null &&
                error.name === "MemoryDocumentConflictError" &&
                typeof error.key === "string"));
    }
}
