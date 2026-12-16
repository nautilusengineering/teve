import type { StoredLine } from "./envelope.js";
import type { SessionView } from "../session-projection/tables.js";
export type StreamLineChecker = (view: SessionView, line: StoredLine, position: number) => void;
export declare function registerStreamLineChecker(checker: StreamLineChecker): void;
export declare function checkStreamLineIfRegistered(view: SessionView, line: StoredLine, position: number): void;
