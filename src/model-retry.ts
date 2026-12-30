const MAX_EMPTY_RESPONSE_RETRIES = 3;
const MAX_TRANSIENT_RETRIES = 4;
export const MAX_MODEL_STREAM_ATTEMPTS = 1 + MAX_TRANSIENT_RETRIES + MAX_EMPTY_RESPONSE_RETRIES;

export interface EmptyResponseNudge {
  reason: "empty" | "length";
  truncatedToolNames?: readonly string[];
}

interface ModelRetryState {
  emptyRetries: number;
  transientRetries: number;
  nudge?: EmptyResponseNudge;
}

export function readModelRetryState(checkpoint: unknown): ModelRetryState {
  if (checkpoint === "empty" || checkpoint === "length") {
    return { emptyRetries: 1, transientRetries: 0, nudge: { reason: checkpoint } };
  }
  if (typeof checkpoint === "object" && checkpoint !== null) return checkpoint as ModelRetryState;
  return { emptyRetries: 0, transientRetries: 0 };
}

export function nextModelRetry(state: ModelRetryState, nudge: EmptyResponseNudge | undefined): ModelRetryState | undefined {
  if (nudge === undefined) {
    if (state.transientRetries >= MAX_TRANSIENT_RETRIES) return;
    return { ...state, transientRetries: state.transientRetries + 1 };
  }
  if (state.emptyRetries >= MAX_EMPTY_RESPONSE_RETRIES || (nudge.reason === "length" && state.nudge?.reason === "length")) return;
  return { ...state, emptyRetries: state.emptyRetries + 1, nudge };
}
