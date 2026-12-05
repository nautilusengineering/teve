import * as wf from "@temporalio/workflow";
import { utf8Length } from "../../shared.js";
import { PROGRAM_LIMITS as limit } from "../code-mode/limits.js";
const { runWorkflowProgramStep } = wf.proxyActivities({
    startToCloseTimeout: limit.slotWaitMs + limit.wallMs + 3_000,
    scheduleToCloseTimeout: "60 seconds",
    retry: { maximumAttempts: 3 },
});
const bytes = (value) => utf8Length(JSON.stringify(value) ?? "");
export async function driveProgram(start, host) {
    let input = start;
    let completedHostCalls = 0;
    let hostCalls = 0;
    let agentCalls = 0;
    let progress = 0;
    let lastIndex = -1;
    const logs = [];
    const fail = (code, message, logs = []) => {
        throw new Error(`${code}: ${message} (completedHostCalls: ${completedHostCalls})` +
            (logs.length === 0 ? "" : `\nConsole output:\n${logs.join("\n").slice(0, 4000)}`));
    };
    const reserveStep = () => {
        try {
            host.reserveHistory(2 * limit.envelope + 16 * 1024);
        }
        catch (error) {
            fail("PROGRAM_HISTORY_LIMIT", error instanceof Error ? error.message : String(error));
        }
    };
    const run = async () => {
        if (utf8Length(start.js) > limit.source)
            fail("PROGRAM_SOURCE_LIMIT", "Program source exceeds 32 KiB.");
        reserveStep();
        while (true) {
            if (Date.now() - start.startedAtMs >= limit.elapsedMs)
                fail("PROGRAM_DEADLINE", "The program exceeded 15 minutes.");
            if (bytes(input) > limit.envelope)
                fail("PROGRAM_ENVELOPE_LIMIT", "The step input exceeds 256 KiB.");
            const result = await runWorkflowProgramStep(input).catch((error) => {
                if (wf.isCancellation(error))
                    throw error;
                return fail("PROGRAM_STEP_FAILED", error instanceof Error ? error.message : String(error), logs);
            });
            if (result.status === "interrupted" && utf8Length(result.continuation) > limit.continuation) {
                fail("PROGRAM_CONTINUATION_LIMIT", "The continuation exceeds 256 KiB.");
            }
            if (bytes(result) > limit.envelope)
                fail("PROGRAM_ENVELOPE_LIMIT", "The step result exceeds 256 KiB.");
            logs.push(...result.logs);
            if (bytes(logs) > limit.logs)
                fail("PROGRAM_LOG_LIMIT", "Console output exceeds 8 KiB.");
            if (progress + result.progress.length > limit.progress ||
                result.progress.some(({ update }) => bytes(update) > limit.progressValue)) {
                fail("PROGRAM_PROGRESS_LIMIT", "The program may publish up to 16 progress updates of 1 KiB each.");
            }
            progress += result.progress.length;
            for (const { update } of result.progress)
                host.progress(update);
            if (result.status === "completed") {
                if (bytes(result.result) > limit.hostValue)
                    fail("PROGRAM_OUTPUT_LIMIT", "The program result exceeds 16 KiB.");
                return logs.length === 0 ? result.result : { result: result.result, logs };
            }
            if (result.status === "failed")
                fail(result.code, result.error, logs);
            if (result.status !== "interrupted")
                throw new Error("Invalid program status.");
            const { continuation, requests } = result;
            if (requests.length === 0 || requests.length > limit.concurrentCalls) {
                fail("PROGRAM_CONCURRENCY_LIMIT", "A batch must have between one and four host calls.");
            }
            hostCalls += requests.length;
            agentCalls += requests.filter(({ kind }) => kind === "agent").length;
            if (hostCalls > limit.hostCalls)
                fail("PROGRAM_HOST_LIMIT", "A program may make at most 16 host calls.");
            if (agentCalls > start.maxSubagents)
                fail("PROGRAM_SUBAGENT_LIMIT", `A program may call at most ${start.maxSubagents} agents.`);
            for (const request of requests) {
                if (!Number.isSafeInteger(request.index) || request.index <= lastIndex)
                    fail("PROGRAM_PROTOCOL", "Invalid host call index.");
                lastIndex = request.index;
                const { index: _index, kind: _kind, ...value } = request;
                if (bytes(value) > limit.hostValue)
                    fail("PROGRAM_HOST_VALUE_LIMIT", "A host call exceeds 16 KiB.");
            }
            // Reserve the resume envelope before any host effect. Each outcome includes a bounded value and its index.
            const resume = { programId: start.programId, step: input.step + 1, continuation, outcomes: [] };
            if (bytes(resume) + requests.length * (limit.hostValue + 128) > limit.envelope) {
                fail("PROGRAM_ENVELOPE_LIMIT", "The continuation leaves insufficient room for the host outcomes.");
            }
            reserveStep();
            const outcomes = await Promise.all(requests.map(async (request) => {
                const { index } = request;
                try {
                    const output = await host.dispatch(request);
                    if (bytes(output) > limit.hostValue)
                        throw new Error("Host output exceeds 16 KiB.");
                    completedHostCalls++;
                    return { index, status: "completed", output };
                }
                catch (error) {
                    if (wf.CancellationScope.current().consideredCancelled)
                        throw error;
                    const message = error instanceof Error ? error.message : String(error);
                    return { index, status: "failed", error: message.slice(0, 1024) };
                }
            }));
            input = { ...resume, outcomes };
        }
    };
    try {
        return await wf.CancellationScope.withTimeout(Math.max(1, limit.elapsedMs - (Date.now() - start.startedAtMs)), run);
    }
    catch (error) {
        if (wf.isCancellation(error) && !wf.CancellationScope.current().consideredCancelled) {
            fail("PROGRAM_DEADLINE", "The program exceeded 15 minutes.");
        }
        throw error;
    }
}
