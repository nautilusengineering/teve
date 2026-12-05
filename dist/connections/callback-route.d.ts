import { type Client } from "@temporalio/client";
import { type RequestHandler } from "../channels/server.js";
export declare const CONNECTION_CALLBACK_ROUTES: string[];
/**
 * Creates the function that serves the sign-in callback route for every agent
 * of a Temporal namespace. It returns `undefined` for any other path. `teve
 * dev` and `teve start` serve it. A server of your own can call it with a `Request`.
 */
export declare function createConnectionCallbackRoutes(options: {
    client: Client;
}): RequestHandler;
