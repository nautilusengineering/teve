const wallMs = 10_000;
export const PROGRAM_LIMITS = {
    source: 32 * 1024,
    envelope: 256 * 1024,
    continuation: 256 * 1024,
    hostValue: 16 * 1024,
    hostCalls: 16,
    concurrentCalls: 4,
    progress: 16,
    progressValue: 1024,
    logs: 8 * 1024,
    cpuMs: 2_000,
    wallMs,
    slotWaitMs: wallMs + 2_000,
    memory: 64 * 1024 * 1024,
    elapsedMs: 15 * 60_000,
};
