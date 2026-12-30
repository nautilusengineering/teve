// Copied from vercel/eve@c01bd20f4cd7, packages/eve/src/channel/auth/vercel-oidc-project.ts.
// Copyright 2026 Vercel, Inc. Apache-2.0; see src/vendor/eve/LICENSE. teve changed the import paths.
import type { CurrentVercelProject } from "./types.js";

type VercelOidcProjectResolver = () =>
  | CurrentVercelProject
  | undefined
  | Promise<CurrentVercelProject | undefined>;

const projectResolvers = new WeakMap<Request, VercelOidcProjectResolver>();

export async function withVercelOidcProjectResolver<T>(
  input: {
    readonly request: Request;
    readonly resolveCurrentProject: VercelOidcProjectResolver;
  },
  callback: () => Promise<T> | T,
): Promise<T> {
  const previous = projectResolvers.get(input.request);
  projectResolvers.set(input.request, input.resolveCurrentProject);
  try {
    return await callback();
  } finally {
    if (previous === undefined) {
      projectResolvers.delete(input.request);
    } else {
      projectResolvers.set(input.request, previous);
    }
  }
}

export async function resolveVercelOidcCurrentProject(
  request: Request,
): Promise<CurrentVercelProject | undefined> {
  const resolver = projectResolvers.get(request);
  return resolver === undefined ? undefined : await resolver();
}
