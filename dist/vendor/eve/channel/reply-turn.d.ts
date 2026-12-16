import type { TurnStarted } from "../protocol/session-events/families/turn.js";
import type { SessionView } from "../protocol/session-projection/session-view.js";
export declare function startsReplyTurn(event: TurnStarted, view: SessionView): boolean;
