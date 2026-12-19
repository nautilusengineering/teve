import { acquireSandboxLeaseLock, LEASE_WAIT_MS, releaseSandboxLeaseLock, SandboxLeaseTimeoutError, } from "./sandbox-lease-lock.js";
const activeGroups = new Map();
function readSandboxName(sandbox) {
    const candidate = sandbox.name;
    return typeof candidate === "string" && candidate.length > 0 ? candidate : undefined;
}
function isSameSandbox(existing, sandbox, sandboxName) {
    if (existing.sandboxName !== undefined && sandboxName !== undefined) {
        return existing.sandboxName === sandboxName;
    }
    return existing.lastLiveEntry.sandbox === sandbox;
}
function createEntry(sandbox, rules, abortSignal) {
    let resolveReady;
    let rejectReady;
    const ready = new Promise((resolve, reject) => {
        resolveReady = resolve;
        rejectReady = reject;
    });
    void ready.catch(() => { });
    return {
        abortSignal,
        deadlineMs: Date.now() + LEASE_WAIT_MS,
        ready,
        rejectReady,
        resolveReady,
        rules,
        sandbox,
    };
}
function pickLiveEntry(group) {
    for (const entry of group.entries) {
        if (!entry.abortSignal?.aborted)
            return entry;
    }
    return undefined;
}
function pickLiveSandbox(group) {
    const live = pickLiveEntry(group);
    if (live !== undefined) {
        group.lastLiveEntry = live;
        return live.sandbox;
    }
    return group.lastLiveEntry.sandbox;
}
function mergeLeaseRules(entries) {
    const merged = {};
    for (const entry of entries) {
        for (const [host, hostRules] of Object.entries(entry.rules)) {
            (merged[host] ??= []).push(...hostRules);
        }
    }
    return merged;
}
function awaitWithAbort(work, signal) {
    if (signal === undefined)
        return work;
    if (signal.aborted)
        return Promise.reject(signal.reason);
    return new Promise((resolve, reject) => {
        const onAbort = () => reject(signal.reason);
        signal.addEventListener("abort", onAbort, { once: true });
        work.then((value) => {
            signal.removeEventListener("abort", onAbort);
            resolve(value);
        }, (error) => {
            signal.removeEventListener("abort", onAbort);
            reject(error);
        });
    });
}
function closeGroup(group) {
    if (activeGroups.get(group.sessionId) === group) {
        activeGroups.delete(group.sessionId);
    }
    group.resolveDone();
}
function createGroup(sessionId, sandboxName, scopeKey, owner, broker, initialEntry) {
    let resolveDone;
    const done = new Promise((resolve) => {
        resolveDone = resolve;
    });
    const group = {
        broker,
        cleanupPaths: [],
        done,
        driver: initialEntry,
        entries: new Set([initialEntry]),
        lastLiveEntry: initialEntry,
        owner,
        phase: "acquiring",
        resolveDone,
        sandboxName,
        scopeKey,
        sessionId,
    };
    activeGroups.set(sessionId, group);
    void (async () => {
        let lockAcquired = false;
        let maybeOrphanedLock = false;
        try {
            for (;;) {
                const driver = group.driver;
                const attemptAbort = new AbortController();
                group.attemptAbort = attemptAbort;
                const remainingMs = Math.max(0, driver.deadlineMs - Date.now());
                try {
                    await acquireSandboxLeaseLock(driver.sandbox, group.owner, attemptAbort.signal, remainingMs);
                    lockAcquired = true;
                    break;
                }
                catch (error) {
                    const driverAborted = driver.abortSignal?.aborted || attemptAbort.signal.aborted;
                    if (!driverAborted && !(error instanceof SandboxLeaseTimeoutError))
                        throw error;
                    if (driverAborted)
                        maybeOrphanedLock = true;
                    if (!driverAborted) {
                        const now = Date.now();
                        for (const item of group.entries) {
                            if (item !== driver && item.deadlineMs <= now) {
                                if (!item.abortSignal?.aborted)
                                    group.lastLiveEntry = item;
                                group.entries.delete(item);
                                item.rejectReady(error);
                            }
                        }
                    }
                    group.entries.delete(driver);
                    const nextDriver = pickLiveEntry(group);
                    if (nextDriver !== undefined) {
                        driver.rejectReady(driver.abortSignal?.aborted ? driver.abortSignal.reason : error);
                        group.driver = nextDriver;
                        group.lastLiveEntry = nextDriver;
                        continue;
                    }
                    if (!driver.abortSignal?.aborted) {
                        group.lastLiveEntry = driver;
                    }
                    group.entries.add(driver);
                    throw driver.abortSignal?.aborted ? driver.abortSignal.reason : error;
                }
            }
            group.phase = "installing";
            let installed = false;
            for (;;) {
                for (const item of group.entries) {
                    if (item.abortSignal?.aborted)
                        group.entries.delete(item);
                }
                const snapshot = [...group.entries];
                const installEntry = snapshot[0];
                if (installEntry === undefined) {
                    group.phase = "releasing";
                    await finishGroupRelease(group, installed, pickLiveSandbox(group)).catch(() => { });
                    return;
                }
                group.lastLiveEntry = installEntry;
                try {
                    await broker(installEntry.sandbox, mergeLeaseRules(snapshot));
                    installed = true;
                }
                catch (error) {
                    if (installEntry.abortSignal?.aborted && pickLiveEntry(group) !== undefined) {
                        installed = true;
                        continue;
                    }
                    throw error;
                }
                if (group.entries.size === snapshot.length)
                    break;
            }
            group.phase = "active";
            for (const item of group.entries) {
                item.resolveReady();
            }
        }
        catch (error) {
            const releaseSandbox = pickLiveSandbox(group);
            const remaining = [...group.entries];
            group.entries.clear();
            group.phase = "releasing";
            if (lockAcquired || maybeOrphanedLock) {
                await finishGroupRelease(group, lockAcquired, releaseSandbox).catch(() => { });
            }
            else {
                closeGroup(group);
            }
            for (const item of remaining) {
                item.rejectReady(error);
            }
        }
    })();
    return group;
}
async function finishGroupRelease(group, clearPolicy, sandbox, fallbackPolicySandbox) {
    const paths = [...new Set(group.cleanupPaths)];
    let removed = false;
    const clear = clearPolicy
        ? async () => {
            try {
                await group.broker(sandbox, null);
            }
            catch (error) {
                if (fallbackPolicySandbox === undefined || fallbackPolicySandbox === sandbox) {
                    throw error;
                }
                await group.broker(fallbackPolicySandbox, null);
            }
        }
        : undefined;
    try {
        await releaseSandboxLeaseLock(sandbox, group.owner, clear, paths, () => {
            removed = true;
        });
    }
    finally {
        if (!removed && paths.length > 0) {
            await Promise.allSettled(paths.map((path) => sandbox.removePath({ path, recursive: true, force: true })));
        }
        closeGroup(group);
    }
}
async function leaveGroup(group, entry, cleanupPaths) {
    if (!group.entries.delete(entry))
        return;
    if (!entry.abortSignal?.aborted) {
        group.lastLiveEntry = entry;
    }
    for (const path of cleanupPaths)
        group.cleanupPaths.push(path);
    if (group.entries.size > 0)
        return;
    group.phase = "releasing";
    const releaseSandbox = !entry.abortSignal?.aborted
        ? entry.sandbox
        : !group.lastLiveEntry.abortSignal?.aborted
            ? group.lastLiveEntry.sandbox
            : entry.sandbox;
    await finishGroupRelease(group, true, releaseSandbox, entry.sandbox);
}
export async function withSessionGitHubLease(input) {
    const { abortSignal, broker, owner, rules, run, sandbox, scopeKey, sessionId } = input;
    const sandboxName = readSandboxName(sandbox);
    let entry;
    let group;
    for (;;) {
        abortSignal?.throwIfAborted();
        const existing = activeGroups.get(sessionId);
        if (existing === undefined) {
            entry = createEntry(sandbox, rules, abortSignal);
            group = createGroup(sessionId, sandboxName, scopeKey, owner, broker, entry);
            break;
        }
        if (scopeKey !== undefined &&
            existing.scopeKey === scopeKey &&
            existing.phase === "acquiring" &&
            existing.entries.size > 0 &&
            existing.broker === broker &&
            isSameSandbox(existing, sandbox, sandboxName)) {
            entry = createEntry(sandbox, rules, abortSignal);
            existing.entries.add(entry);
            group = existing;
            break;
        }
        await awaitWithAbort(existing.done, abortSignal);
    }
    const cancelPendingWaiter = () => {
        if (group.phase === "acquiring") {
            group.entries.delete(entry);
            if (group.driver === entry) {
                group.attemptAbort?.abort(abortSignal?.reason);
            }
        }
        else if (group.phase === "installing") {
            group.entries.delete(entry);
        }
        entry.rejectReady(abortSignal?.reason);
    };
    abortSignal?.addEventListener("abort", cancelPendingWaiter, { once: true });
    try {
        await entry.ready;
        abortSignal?.throwIfAborted();
    }
    catch (error) {
        if (group.phase === "active") {
            await leaveGroup(group, entry, []);
        }
        else if (group.entries.size === 0) {
            await group.done;
        }
        throw error;
    }
    finally {
        abortSignal?.removeEventListener("abort", cancelPendingWaiter);
    }
    try {
        return await run();
    }
    finally {
        await leaveGroup(group, entry, input.cleanupPaths);
    }
}
