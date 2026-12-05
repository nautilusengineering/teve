import type { CurrentVercelProject } from "./types.js";
type VercelOidcProjectResolver = () => CurrentVercelProject | undefined | Promise<CurrentVercelProject | undefined>;
export declare function withVercelOidcProjectResolver<T>(input: {
    readonly request: Request;
    readonly resolveCurrentProject: VercelOidcProjectResolver;
}, callback: () => Promise<T> | T): Promise<T>;
export declare function resolveVercelOidcCurrentProject(request: Request): Promise<CurrentVercelProject | undefined>;
export {};
