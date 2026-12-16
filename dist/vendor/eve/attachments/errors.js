export class EveAttachmentError extends Error {
    kind;
    adapterKind;
    cause;
    constructor(input) {
        super(input.message);
        this.name = "EveAttachmentError";
        this.kind = input.kind;
        if (input.adapterKind !== undefined) {
            this.adapterKind = input.adapterKind;
        }
        if (input.cause !== undefined) {
            this.cause = input.cause;
        }
    }
}
