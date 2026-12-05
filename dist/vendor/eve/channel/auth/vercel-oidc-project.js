const VERCEL_OIDC_PROJECT_RESOLVERS = Symbol.for("eve.vercel-oidc-project-resolvers");
const globalResolverRegistry = globalThis;
if (globalResolverRegistry[VERCEL_OIDC_PROJECT_RESOLVERS] === undefined) {
    globalResolverRegistry[VERCEL_OIDC_PROJECT_RESOLVERS] = new WeakMap();
}
const projectResolvers = globalResolverRegistry[VERCEL_OIDC_PROJECT_RESOLVERS];
export async function withVercelOidcProjectResolver(input, callback) {
    const previous = projectResolvers.get(input.request);
    projectResolvers.set(input.request, input.resolveCurrentProject);
    try {
        return await callback();
    }
    finally {
        if (previous === undefined) {
            projectResolvers.delete(input.request);
        }
        else {
            projectResolvers.set(input.request, previous);
        }
    }
}
export async function resolveVercelOidcCurrentProject(request) {
    const resolver = projectResolvers.get(request);
    return resolver === undefined ? undefined : await resolver();
}
