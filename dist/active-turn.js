import { identified } from "./interactions.js";
export const TURN_STATE_QUERY = "turnState";
function principal(auth) {
    if (!identified(auth))
        return null;
    return { id: auth.principalId, type: auth.principalType, ...(auth.issuer !== undefined && { issuer: auth.issuer }) };
}
export class TurnParticipants {
    caller;
    steeredBy = [];
    constructor(auth) {
        this.caller = principal(auth);
    }
    join(auth, kind = "message") {
        const sender = principal(auth);
        if (!sender || (kind === "question-answer" && !this.caller))
            return;
        const matches = (other) => sender.id === other.id && sender.type === other.type && sender.issuer === other.issuer;
        if (this.caller && matches(this.caller)) {
            if (kind === "message")
                this.steeredBy.length = 0;
        }
        else if (this.steeredBy.length < 16 && !this.steeredBy.some(matches)) {
            this.steeredBy.push(sender);
        }
    }
}
