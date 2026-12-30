export declare const SESSION_INBOX_CONTEXT_KEY = "eve.sessionInbox";
export declare const SESSION_INBOX_SESSION_ID_METADATA_KEY = "sessionId";
export interface SessionInboxAddress {
    readonly sessionId: string;
    readonly inbox?: string;
}
export declare function isSessionInboxAddress(value: unknown): value is SessionInboxAddress;
export declare function isReservedSessionCommandToken(token: string): boolean;
export declare function sessionCommandHookToken(sessionId: string): string;
export declare function isSessionCommandHookToken(token: string): boolean;
export declare function sessionInboxHookToken(token: string): string;
export declare function isSessionInboxHookToken(token: string): boolean;
export declare function logicalSessionInboxToken(token: string): string | undefined;
export declare function logicalSessionToken(address: string | SessionInboxAddress): string;
