import { setTimeout } from "node:timers/promises";
import { createRunner, createSignedContinuationCodec, getHostFunctionContext, RunError } from "run";
import { digest, plainJson } from "../../dynamic-step.js";
import { readCheckpoint, signCheckpoint } from "./continuation.js";
import { PROGRAM_LIMITS as LIMIT } from "./limits.js";
import { parseHostAction } from "./requests.js";
import { ProgramSigningKeyError, readProgramSigningKeys } from "./signing-keys.js";
// Change this identifier when the wrapper or the pinned interpreter changes.
const VERSION = "teve-code-mode-v2/run@2.1.12";
const TOOLS_VERSION = "teve-code-mode-v3-tools/run@2.1.12";
const jsonBytes = (value) => Buffer.byteLength(JSON.stringify(value));
function overLimit(code, label, limit) {
    return new RunError(`${label} exceeds the ${limit}-byte limit.`, code);
}
// Only this wrapper gets the catalog. Every call, including direct access to the
// runner's bridge bindings, is checked again on the Node side.
function wrapTools(tools) {
    const catalog = JSON.stringify(JSON.stringify(tools));
    return `
    const [tools, search] = (() => {
      const catalog = JSON.parse(${catalog});
      const bindings = Object.create(null);
      for (const { name } of catalog) {
        bindings[name] = (input = {}) => __teve.tool(JSON.stringify({ target: name, input })).then(JSON.parse);
      }
      return [Object.freeze(bindings), async ({ query }) => {
        if (typeof query !== "string") throw new TypeError("search() needs a query string.");
        const words = query.toLowerCase().trim().split(/\\s+/);
        const matches = catalog.filter(({ name, description }) => {
          const match = (name + " " + description).toLowerCase();
          return words.every((word) => match.includes(word));
        });
        const results = matches.slice(0, 16).map(({ name, description, inputSchema }) =>
          ({ tool: name, description, signature: name + "(" + JSON.stringify(inputSchema) + ")" }));
        return { results, remaining: matches.length - results.length, searched: catalog.length };
      }];
    })();`;
}
function wrapProgram(js, agents, tools) {
    const entries = Object.entries(agents).map(([name, { description }]) => {
        if (typeof description !== "string") {
            throw new RunError("Every program agent needs a description.", "PROGRAM_INPUT");
        }
        return [name, { description }];
    });
    const catalog = JSON.stringify(JSON.stringify(Object.fromEntries(entries)));
    return `
    const [ctx, console] = (() => {
      const agents = Object.freeze(Object.assign(Object.create(null), JSON.parse(${catalog}, (_, value) =>
        value && typeof value === "object" ? Object.freeze(value) : value)));
      const bridge = (kind, input) => __teve[kind](JSON.stringify(input)).then(JSON.parse);
      let logsFull = false;
      const log = (...values) => {
        if (logsFull) return;
        const text = values.map((value) => {
          if (typeof value === "string") return value;
          try { return JSON.stringify(value) ?? String(value); }
          catch { return String(value); }
        }).join(" ");
        logsFull = !__teveConsole.write(text.slice(0, ${LIMIT.logs + 1}));
      };
      return [Object.freeze({
        agents,
        agent: (target, input) => bridge("agent", { target, input }),
        ask: (request) => bridge("ask", { request }),
        sleep: (seconds) => bridge("sleep", { seconds }),
        progress: (update) => bridge("progress", update),
      }), Object.freeze({ debug: log, error: log, info: log, log, warn: log })];
    })();
    // The runner locks the global console property, but its methods are writable.
    Object.freeze(Object.assign(globalThis.console, console));
    ${tools === undefined ? "" : wrapTools(tools)}
    const value = await (async () => {
${js}
    })();
    return JSON.stringify(value === undefined ? null : value);
  `;
}
function initialCheckpoint(input, source) {
    const { programId, maxSubagents, startedAtMs, agents } = input;
    if (!Number.isSafeInteger(maxSubagents) || maxSubagents < 0) {
        throw new RunError("maxSubagents must be a non-negative integer.", "PROGRAM_INPUT");
    }
    if (!Number.isSafeInteger(startedAtMs) || startedAtMs <= 0 || startedAtMs > Date.now() + 60_000) {
        throw new RunError("Invalid program start time.", "PROGRAM_INPUT");
    }
    return {
        version: input.tools === undefined ? VERSION : TOOLS_VERSION, programId, step: 0, sourceDigest: digest(source),
        deadlineMs: startedAtMs + LIMIT.elapsedMs,
        agentNames: Object.keys(agents), maxSubagents,
        ...(input.tools !== undefined && { toolNames: input.tools.map(({ name }) => name) }),
        hostCalls: 0, agentCalls: 0, completedHostCalls: 0, logBytes: 2, pending: [],
    };
}
function resolveBatch(state, outcomes) {
    const indexed = new Map(outcomes.map((outcome) => [outcome.index, outcome]));
    if (outcomes.length !== state.pending.length || indexed.size !== outcomes.length) {
        throw new RunError("Supply exactly one outcome for every pending request.", "PROGRAM_OUTCOMES");
    }
    return state.pending.map(({ index, interruptionId }) => {
        const value = indexed.get(index);
        if (!value || (value.status !== "completed" && (value.status !== "failed" || typeof value.error !== "string"))) {
            throw new RunError(`Invalid outcome for request ${index}.`, "PROGRAM_OUTCOMES");
        }
        return { interruptionId, value };
    });
}
function interpreterBusy(error) {
    return RunError.isInstance(error) && error.code === "RUN_CONCURRENCY_LIMIT";
}
export async function runWorkflowProgramStep(input, abortSignal) {
    let waitUntil;
    let delay = 100;
    while (true) {
        abortSignal?.throwIfAborted();
        try {
            return await runStep(input, abortSignal);
        }
        catch (error) {
            if (!interpreterBusy(error))
                throw error;
            waitUntil ??= performance.now() + LIMIT.slotWaitMs;
            const remaining = waitUntil - performance.now();
            if (remaining <= 0)
                throw error;
            await setTimeout(Math.min(delay, remaining), undefined, { signal: abortSignal });
            delay = Math.min(delay * 2, 1000);
        }
    }
}
async function runStep(input, abortSignal) {
    const progress = [];
    const logs = [];
    let completedHostCalls = 0;
    let budgetError;
    const failBudget = (error) => {
        budgetError ??= error;
        throw budgetError;
    };
    try {
        const stepStartedAt = performance.now();
        if ("continuation" in input && Buffer.byteLength(input.continuation) > LIMIT.continuation) {
            throw overLimit("PROGRAM_CONTINUATION_LIMIT", "Continuation", LIMIT.continuation);
        }
        if (jsonBytes(input) > LIMIT.envelope) {
            throw overLimit("PROGRAM_ENVELOPE_LIMIT", "Step input", LIMIT.envelope);
        }
        if (typeof input.programId !== "string" || !input.programId || !Number.isSafeInteger(input.step) || input.step < 0) {
            throw new RunError("Invalid program id or step.", "PROGRAM_INPUT");
        }
        const { current: key, previous } = readProgramSigningKeys();
        const previousKeys = previous === undefined ? [] : [previous];
        const codec = createSignedContinuationCodec({
            secret: key,
            verificationSecrets: previousKeys,
            maxAgeMs: LIMIT.elapsedMs,
            maxTokenBytes: LIMIT.continuation,
        });
        let state;
        let source;
        let runnerToken;
        let resolutions;
        if ("continuation" in input) {
            try {
                ({ state, runnerToken } = readCheckpoint(input.continuation, [key, ...previousKeys]));
                if ((state.version !== VERSION && state.version !== TOOLS_VERSION) || state.programId !== input.programId || state.step !== input.step) {
                    throw new Error("The continuation belongs to another program, step, or runner version.");
                }
                source = (await codec.decode(runnerToken)).source;
                if (digest(source) !== state.sourceDigest)
                    throw new Error("The continuation source digest does not match.");
            }
            catch (error) {
                throw new RunError(error instanceof Error ? error.message : "Invalid continuation.", "PROGRAM_CONTINUATION");
            }
            completedHostCalls = state.completedHostCalls;
            const batch = resolveBatch(state, input.outcomes);
            completedHostCalls += batch.filter(({ value }) => value.status === "completed").length;
            resolutions = batch.map(({ interruptionId, value }) => {
                const output = value.status === "completed" ? plainJson(value.output, "Host output") : value.error;
                if (jsonBytes(output) > LIMIT.hostValue) {
                    throw overLimit("PROGRAM_HOST_OUTPUT_LIMIT", "Host output", LIMIT.hostValue);
                }
                const { index } = value;
                return {
                    interruptionId,
                    value: value.status === "completed"
                        ? { index, status: "completed", output }
                        : { index, status: "failed", error: value.error },
                };
            });
        }
        else {
            if (input.step !== 0 || typeof input.js !== "string") {
                throw new RunError("Step zero requires JavaScript source.", "PROGRAM_INPUT");
            }
            if (Buffer.byteLength(input.js) > LIMIT.source) {
                throw overLimit("PROGRAM_SOURCE_LIMIT", "Program source", LIMIT.source);
            }
            source = wrapProgram(input.js, input.agents, input.tools);
            state = initialCheckpoint(input, source);
        }
        const remainingMs = state.deadlineMs - Date.now();
        if (remainingMs <= 0)
            throw new RunError("The program has reached its 15-minute deadline.", "PROGRAM_DEADLINE");
        const wallMs = Math.floor(Math.min(remainingMs, LIMIT.wallMs - (performance.now() - stepStartedAt)));
        if (wallMs < 1)
            throw new RunError("The step reached its wall time limit.", "RUN_TIMEOUT");
        let { hostCalls, agentCalls, logBytes } = state;
        const pending = new Map();
        const readBridgeValue = (json, limit, code, label) => {
            if (typeof json !== "string")
                throw new RunError(`${label} must be JSON.`, "PROGRAM_HOST_INPUT");
            if (Buffer.byteLength(json) > limit)
                failBudget(overLimit(code, label, limit));
            return JSON.parse(json);
        };
        const hostCall = (kind) => (json) => {
            if (budgetError)
                throw budgetError;
            const { interrupt, requestIndex, resume } = getHostFunctionContext();
            if (resume) {
                const value = resume.resolution;
                if (value.status === "failed")
                    throw new RunError(value.error, "PROGRAM_HOST_FAILED");
                return JSON.stringify(value.output);
            }
            const payload = readBridgeValue(json, LIMIT.hostValue, "PROGRAM_HOST_INPUT_LIMIT", "Host input");
            let action;
            try {
                action = parseHostAction(kind, payload);
            }
            catch (error) {
                throw new RunError(error instanceof Error ? error.message : "Invalid host input.", "PROGRAM_HOST_INPUT");
            }
            if (hostCalls >= LIMIT.hostCalls) {
                failBudget(new RunError(`A program may make at most ${LIMIT.hostCalls} host calls.`, "PROGRAM_HOST_CALL_LIMIT"));
            }
            if (pending.size >= LIMIT.concurrentCalls) {
                failBudget(new RunError(`A batch may contain at most ${LIMIT.concurrentCalls} host calls.`, "PROGRAM_CONCURRENT_LIMIT"));
            }
            if (action.kind === "agent") {
                if (!state.agentNames.includes(action.target)) {
                    throw new RunError("That agent is not in the program catalog.", "PROGRAM_AGENT_UNKNOWN");
                }
                if (agentCalls >= state.maxSubagents) {
                    failBudget(new RunError(`This program may call at most ${state.maxSubagents} agents.`, "PROGRAM_SUBAGENT_LIMIT"));
                }
                agentCalls += 1;
            }
            if (action.kind === "tool" && !state.toolNames?.includes(action.target)) {
                throw new RunError("That tool is not in the program catalog.", "PROGRAM_TOOL_UNKNOWN");
            }
            hostCalls += 1;
            pending.set(requestIndex, action);
            return interrupt(requestIndex);
        };
        const runner = createRunner({
            continuationAudience: state.version,
            continuationCodec: codec,
            syncHostFunctions: { __teveConsole: { write: (line) => {
                        if (typeof line !== "string" || line.length > LIMIT.logs)
                            return false;
                        const bytes = jsonBytes(line) + (logBytes === 2 ? 0 : 1);
                        if (logBytes + bytes > LIMIT.logs)
                            return false;
                        logBytes += bytes;
                        logs.push(line);
                        return true;
                    } } },
        });
        const run = await runner.run({
            source,
            continuation: runnerToken,
            continuationContext: { programId: input.programId, sourceDigest: state.sourceDigest },
            resolutions,
            abortSignal,
            hostFunctions: { __teve: {
                    agent: hostCall("agent"),
                    ask: hostCall("ask"),
                    sleep: hostCall("sleep"),
                    ...(state.toolNames !== undefined && { tool: hostCall("tool") }),
                    progress: (json) => {
                        if (budgetError)
                            throw budgetError;
                        if (progress.length >= LIMIT.progress) {
                            failBudget(new RunError(`A step may report at most ${LIMIT.progress} progress updates.`, "PROGRAM_PROGRESS_LIMIT"));
                        }
                        const payload = readBridgeValue(json, LIMIT.progressValue, "PROGRAM_PROGRESS_VALUE_LIMIT", "Progress update");
                        const update = plainJson(payload, "Progress update");
                        progress.push({ index: getHostFunctionContext().requestIndex, update });
                        return "null";
                    },
                } },
            limits: {
                timeoutMs: wallMs,
                cpuTimeoutMs: LIMIT.cpuMs,
                memoryLimitBytes: LIMIT.memory,
                maxConsoleOutputBytes: 1,
                maxSourceBytes: 4 * LIMIT.envelope,
                maxResultBytes: 6 * LIMIT.envelope + 1024,
                maxContinuationBytes: LIMIT.continuation,
                maxHostFunctionArgumentsBytes: 6 * LIMIT.hostValue + 1024,
                maxHostFunctionOutputBytes: 6 * LIMIT.hostValue + 1024,
                maxBridgeRequests: 4096,
                maxInFlightBridgeRequests: 64,
            },
        });
        if (budgetError)
            throw budgetError;
        const records = { progress, logs, completedHostCalls };
        let result;
        if (run.status === "interrupted") {
            const next = run.interruptions.map(({ id, payload }) => ({ index: payload, interruptionId: id }))
                .sort((left, right) => left.index - right.index);
            const requests = next.map(({ index }) => {
                const action = pending.get(index);
                if (!action)
                    throw new Error("The interpreter suspended at an unknown request.");
                return { ...action, index };
            });
            const continuation = signCheckpoint({
                ...state, step: state.step + 1, pending: next, hostCalls, agentCalls, completedHostCalls, logBytes,
            }, run.continuation, key);
            if (Buffer.byteLength(continuation) > LIMIT.continuation) {
                throw overLimit("PROGRAM_CONTINUATION_LIMIT", "Continuation", LIMIT.continuation);
            }
            result = { status: "interrupted", continuation, requests, ...records };
        }
        else {
            if (typeof run.value !== "string")
                throw new RunError("The program must return JSON.", "PROGRAM_RESULT");
            if (Buffer.byteLength(run.value) > LIMIT.envelope) {
                throw overLimit("PROGRAM_ENVELOPE_LIMIT", "Step output", LIMIT.envelope);
            }
            result = { status: "completed", result: plainJson(JSON.parse(run.value), "Program result"), ...records };
        }
        if (jsonBytes(result) > LIMIT.envelope) {
            throw overLimit("PROGRAM_ENVELOPE_LIMIT", "Step output", LIMIT.envelope);
        }
        if (Date.now() >= state.deadlineMs) {
            throw new RunError("The program has reached its 15-minute deadline.", "PROGRAM_DEADLINE");
        }
        if (performance.now() - stepStartedAt >= LIMIT.wallMs) {
            throw new RunError("The step reached its wall time limit.", "RUN_TIMEOUT");
        }
        return result;
    }
    catch (caught) {
        abortSignal?.throwIfAborted();
        const error = budgetError ?? caught;
        if (interpreterBusy(error))
            throw error;
        const message = error instanceof Error ? error.message : "Program step failed.";
        const code = error instanceof ProgramSigningKeyError ? "PROGRAM_CONFIG" :
            RunError.isInstance(error) ? error.code : "PROGRAM_ERROR";
        if (code === "RUN_CONTINUATION_TOO_LARGE" || (code === "RUN_PROTOCOL_ERROR" && /continuation.*(?:large|limit|exceed)/i.test(message))) {
            return { status: "failed", code: "PROGRAM_CONTINUATION_LIMIT",
                error: `Continuation exceeds the ${LIMIT.continuation}-byte limit.`, progress, logs, completedHostCalls };
        }
        return { status: "failed", code, error: message.slice(0, 1024), progress, logs, completedHostCalls };
    }
}
