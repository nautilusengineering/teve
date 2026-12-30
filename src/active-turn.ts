import type { SessionAuthContext } from "./channels/shims/channel.js";
import { identified } from "./interactions.js";
import type { Principal } from "./vendor/eve/protocol/session-events/envelope.js";

export const TURN_STATE_QUERY = "turnState";

export type ActiveTurnWaitKind = "approval" | "question" | "sign_in" | "tasks";

export interface ActiveTurnTaskSummary {
  readonly id: string;
  readonly tool: string;
  readonly label?: string;
}

export interface ActiveTurnSnapshot {
  readonly status: "idle" | "running" | "paused";
  readonly turnId?: string;
  readonly caller?: Principal | null;
  readonly steeredBy?: readonly Principal[];
  readonly waitingOn?: readonly ActiveTurnWaitKind[];
  readonly workingTasks?: readonly ActiveTurnTaskSummary[];
  readonly truncated?: true;
}

function principal(auth: SessionAuthContext | null | undefined): Principal | null {
  if (!identified(auth)) return null;
  return { id: auth.principalId, type: auth.principalType, ...(auth.issuer !== undefined && { issuer: auth.issuer }) };
}

export class TurnParticipants {
  readonly caller: Principal | null;
  readonly steeredBy: Principal[] = [];

  constructor(auth: SessionAuthContext | null) {
    this.caller = principal(auth);
  }

  join(auth: SessionAuthContext | null | undefined, kind: "message" | "question-answer" | "context" = "message") {
    const sender = principal(auth);
    if (!sender || (kind === "question-answer" && !this.caller)) return;
    const matches = (other: Principal) =>
      sender.id === other.id && sender.type === other.type && sender.issuer === other.issuer;
    if (this.caller && matches(this.caller)) {
      if (kind === "message") this.steeredBy.length = 0;
    } else if (this.steeredBy.length < 16 && !this.steeredBy.some(matches)) {
      this.steeredBy.push(sender);
    }
  }
}
