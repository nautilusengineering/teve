// Copied from vercel/eve@53cecd7e58f1, packages/eve/src/runtime/schedules/named-scope.ts.
// Copyright 2026 Vercel, Inc. Apache-2.0; see src/vendor/eve/LICENSE. teve changed the import paths.
import type {
  DynamicSchedulesDefinition,
  ScheduleNamedScope,
} from "../../public/schedules/subscription.js";

type AnyDefinition = DynamicSchedulesDefinition<any, any, any>;

const built = new WeakMap<object, Map<string, AnyDefinition>>();

export function namedScopeCollectionName(
  definitionName: string,
  scopeName: string,
  scope: ScheduleNamedScope<any, any>,
): string {
  return (typeof scope === "function" ? undefined : scope.id) ?? `${definitionName}/${scopeName}`;
}

export function namedScopeDefinition(definition: AnyDefinition, scopeName: string): AnyDefinition {
  const entry =
    definition.scopes !== undefined && Object.hasOwn(definition.scopes, scopeName)
      ? definition.scopes[scopeName]
      : undefined;
  if (entry === undefined)
    throw new Error(
      `Dynamic schedules definition has no scope "${scopeName}". Its scopes are: ${Object.keys(definition.scopes ?? {}).join(", ") || "none"}.`,
    );
  let scopes = built.get(definition);
  if (scopes === undefined) {
    scopes = new Map();
    built.set(definition, scopes);
  }
  const existing = scopes.get(scopeName);
  if (existing !== undefined) return existing;

  const scope = typeof entry === "function" ? { resolve: entry } : entry;
  const { scopes: _scopes, id: _id, ...shared } = definition;
  const preparePayload = scope.preparePayload ?? shared.preparePayload;
  const scoped: AnyDefinition = {
    ...shared,
    ...(scope.run !== undefined && { run: scope.run }),
    ...(scope.approval !== undefined && { approval: { ...shared.approval, ...scope.approval } }),
    ...(preparePayload !== undefined && {
      preparePayload: (payload: unknown, context: object) =>
        preparePayload(payload, { ...context, scopeName } as never),
    }),
    scope: (context) => scope.resolve({ ...context, scopeName }),
  };
  scopes.set(scopeName, scoped);
  return scoped;
}
