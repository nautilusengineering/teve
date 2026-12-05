/** What a worker knows when it chooses the credential of a turn. */
export interface ClaudeCredentialRequest {
  agent: string;
  sessionId: string;
  turnId: string;
  model: string;
  /** The attempt of the turn's activity, from 1. A later attempt follows a failure, such as a limit of the plan. */
  attempt: number;
}

/** A sign-in to a Claude plan for one turn. The plan pays for the turn. */
export interface ClaudePlanCredential {
  id: string;
  token: string;
}

/** A credential of the Claude API for one turn. The API account pays for the turn. */
export interface ClaudeApiCredential {
  id: string;
  api: {
    /** An API key, sent as `x-api-key`. Give this or `authToken`. */
    key?: string;
    authToken?: string;
    /** Where the API is, such as `https://ai-gateway.vercel.sh`. Default: the worker's `ANTHROPIC_BASE_URL`, or Anthropic's API. */
    baseUrl?: string;
  };
}

/** A credential for one turn. */
export type ClaudeCredential = ClaudePlanCredential | ClaudeApiCredential;

/** One window of a plan's limit. */
export interface ClaudeLimitWindow {
  /** The share of the window that is used, from 0 to 1. */
  utilization?: number;
  /** When the window starts again, in milliseconds since 1970. */
  resetsAt?: number;
  status?: string;
}

/** What Claude Code reported about a plan's limits during a turn. */
export interface ClaudeLimitReport {
  credentialId: string;
  agent: string;
  sessionId: string;
  model: string;
  status: string;
  /** The windows by name, such as `five_hour` and `seven_day`. A name that ends in a model's name limits that model. */
  windows: Record<string, ClaudeLimitWindow>;
}

export interface ClaudeCredentials {
  /** The credential of a turn. Undefined uses the credential in the worker's environment. */
  pick(request: ClaudeCredentialRequest): Promise<ClaudeCredential | undefined>;
  /** Called each time Claude Code reports the limits of the credential that a turn uses. Its failures are ignored. */
  report?(report: ClaudeLimitReport): void | Promise<void>;
}

export interface RateLimitInfo {
  status?: string;
  rateLimitType?: string;
  utilization?: number;
  resetsAt?: number;
  unifiedWindows?: Record<string, { utilization?: number; resetsAt?: number; status?: string }>;
}

const millis = (seconds: number | undefined) => (typeof seconds === "number" ? seconds * 1000 : undefined);

/** The windows of a `rate_limit_event`. Claude Code sends every window that it knows, or only the window that changed. */
export function limitWindows(info: RateLimitInfo): Record<string, ClaudeLimitWindow> {
  const windows: Record<string, ClaudeLimitWindow> = {};
  const add = (name: string, window: { utilization?: number; resetsAt?: number; status?: string }) => {
    windows[name] = {
      ...(typeof window.utilization === "number" && { utilization: window.utilization }),
      ...(millis(window.resetsAt) !== undefined && { resetsAt: millis(window.resetsAt) }),
      ...(typeof window.status === "string" && { status: window.status }),
    };
  };
  for (const [name, window] of Object.entries(info.unifiedWindows ?? {})) add(name, window);
  if (info.rateLimitType !== undefined && windows[info.rateLimitType] === undefined) {
    add(info.rateLimitType, { utilization: info.utilization, resetsAt: info.resetsAt, status: info.status });
  }
  return windows;
}

export interface ClaudeCredentialCheck {
  ok: boolean;
  error?: string;
  status?: string;
  windows: Record<string, ClaudeLimitWindow>;
}
