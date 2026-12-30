import { type SessionHost } from "./session.js";
export declare function matchPath(route: string, pathname: string): Record<string, string> | undefined;
export declare function scoped(host: SessionHost, response: Response): Response;
