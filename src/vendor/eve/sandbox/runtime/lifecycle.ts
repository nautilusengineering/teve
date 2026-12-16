// Copied from vercel/eve@c01bd20f4cd7, packages/eve/src/sandbox/runtime/lifecycle.ts.
// Copyright 2026 Vercel, Inc. Apache-2.0; see src/vendor/eve/LICENSE. teve changed the import paths.
export type SandboxLifecycleEvent =
  | {
      readonly kind: "mutated";
      readonly sessionId: string;
      readonly paths?: readonly string[];
    }
  | {
      readonly kind: "recreated";
      readonly sessionId: string;
    }
  | {
      readonly kind: "stopped";
      readonly sessionId: string;
      readonly reason: "stopped" | "deleted" | "session-end";
    };

export type SandboxLifecycleListener = (event: SandboxLifecycleEvent) => void;

const listeners = new Set<SandboxLifecycleListener>();

export function onSandboxLifecycle(listener: SandboxLifecycleListener): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

export function emitSandboxLifecycle(event: SandboxLifecycleEvent): void {
  for (const listener of listeners) {
    listener(event);
  }
}
