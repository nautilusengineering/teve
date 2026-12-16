type EveAttachmentErrorKind = "resolver-threw";
interface EveAttachmentErrorInput {
    readonly kind: EveAttachmentErrorKind;
    readonly message: string;
    readonly adapterKind?: string;
    readonly cause?: unknown;
}
export declare class EveAttachmentError extends Error {
    readonly kind: EveAttachmentErrorKind;
    readonly adapterKind?: string;
    readonly cause?: unknown;
    constructor(input: EveAttachmentErrorInput);
}
export {};
