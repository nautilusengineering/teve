import { type Server } from "node:http";
export type RequestHandler = (request: Request, info?: {
    ip?: string | null;
}) => Promise<Response | undefined>;
/**
 * Reads a request body up to `maxBytes`, checking `content-length` first and cancelling
 * the stream immediately if chunked bytes exceed `maxBytes`. Returns `undefined` when oversized.
 */
export declare function readBoundedRequestBytes(request: Pick<Request, "body" | "headers">, maxBytes: number): Promise<Buffer | undefined>;
/** Streams channel responses and cancels them on disconnect. Omitting the host binds all interfaces. */
export declare function serveChannels(handler: RequestHandler, port: number, host?: string): Promise<Server>;
