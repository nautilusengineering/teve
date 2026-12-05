import { EVE_MESSAGE_STREAM_VERSION } from "../protocol/session-http.js";
export type MessageStreamVersion = typeof EVE_MESSAGE_STREAM_VERSION;
export declare function readMessageStreamVersion(headers: Headers): MessageStreamVersion;
