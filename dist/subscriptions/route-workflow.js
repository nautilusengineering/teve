import * as wf from "@temporalio/workflow";
import { utf8Length } from "../shared.js";
import { heldByCaller, isAnonymousAuth, ownerScopeKey } from "./identity.js";
import { DEFAULT_DELIVERY_DEADLINE_MS, EMIT_EVENT_UPDATE, EMIT_RECEIPT_TTL_MS, MAX_BINDINGS_PER_ROUTE, MAX_CLOSED_SESSIONS, MAX_CONCURRENT_DELIVERIES, MAX_EMIT_RECEIPTS, MAX_OCCURRENCE_DATA_BYTES, MAX_OCCURRENCE_ID_BYTES, MAX_PENDING_DELIVERIES, MAX_PENDING_DELIVERY_BYTES, MAX_REGISTER_RECEIPTS, MAX_TOMBSTONES, MAX_TTL_MS, MAX_WATCH_ID_LENGTH, MIN_TTL_MS, REGISTER_RECEIPT_TTL_MS, REGISTER_SUBSCRIPTION_UPDATE, ROUTE_CAN_UPDATE_THRESHOLD, STOP_SUBSCRIPTION_UPDATE, SUBSCRIPTION_CAPACITY_ERROR, SUBSCRIPTION_DEADLINE_EXPIRED, SUBSCRIPTION_INVALID_REQUEST, TOMBSTONE_TTL_MS, } from "./types.js";
const register = wf.defineUpdate(REGISTER_SUBSCRIPTION_UPDATE);
const stop = wf.defineUpdate(STOP_SUBSCRIPTION_UPDATE);
const emit = wf.defineUpdate(EMIT_EVENT_UPDATE);
const MAX_DELIVERY_ATTEMPT_MS = 30_000;
const MAX_BINDING_BYTES = 4 * 1024;
const ID_PART = /^[A-Za-z0-9_-]{1,96}$/;
const WATCH_ID = /^[A-Za-z0-9_-]+$/;
const deliveryKey = ({ binding, occurrence }) => JSON.stringify([binding.watchId, occurrence.id]);
const generationKey = ({ bindingId, generation }) => JSON.stringify([bindingId, generation]);
const lineageKey = (sessionId, firstExecutionRunId) => JSON.stringify([sessionId, firstExecutionRunId]);
function checkDeadline(now, deadlineAt) {
    if (!Number.isSafeInteger(deadlineAt) || now > deadlineAt) {
        throw wf.ApplicationFailure.nonRetryable("The subscription request deadline has passed.", SUBSCRIPTION_DEADLINE_EXPIRED);
    }
}
function capacity(message) {
    throw wf.ApplicationFailure.retryable(message, SUBSCRIPTION_CAPACITY_ERROR);
}
function invalid(message) {
    throw wf.ApplicationFailure.nonRetryable(message, SUBSCRIPTION_INVALID_REQUEST);
}
export function createSubscriptionRouteWorkflow(deliverActivity) {
    return async function subscriptionRoute(input) {
        const { carry, ...route } = input;
        const bindings = new Map(carry?.bindings.map((binding) => [binding.bindingId, binding]));
        const pending = new Map(carry?.pendingDeliveries.map((delivery) => [deliveryKey(delivery), delivery]));
        const emitReceipts = new Map(carry?.emitReceipts);
        const registerReceipts = new Map(carry?.registerReceipts);
        const tombstones = new Map(carry?.tombstones.map((tombstone) => [generationKey(tombstone), tombstone]));
        const closedSessions = new Map(carry?.closedSessions);
        let untrackedClosureUntil = carry?.untrackedClosureUntil ?? 0;
        const inFlight = new Set();
        const deliveringTo = new Set();
        let pendingBytes = [...pending.values()].reduce((total, delivery) => total + delivery.bytes, 0);
        let handledUpdates = 0;
        let changed = 0;
        const updated = () => {
            handledUpdates += 1;
            changed += 1;
        };
        function retire(binding, now) {
            if (bindings.get(binding.bindingId)?.generation !== binding.generation)
                return;
            bindings.delete(binding.bindingId);
            const { bindingId, generation, operationId, watchId, registerDeadlineAt } = binding;
            const expiresAt = Math.max(now + TOMBSTONE_TTL_MS, registerDeadlineAt + 1);
            tombstones.set(generationKey(binding), { bindingId, generation, operationId, watchId, expiresAt });
            // Receipts for refresh operations must also report the stop when replayed.
            for (const [id, receipt] of registerReceipts) {
                if (receipt.result.id === watchId && receipt.result.status === "active") {
                    registerReceipts.set(id, { ...receipt, result: { status: "stopped", id: watchId } });
                }
            }
        }
        function removePending(key, delivery) {
            pending.delete(key);
            pendingBytes -= delivery.bytes;
        }
        function prune(now) {
            for (const [id, receipt] of registerReceipts)
                if (receipt.expiresAt <= now)
                    registerReceipts.delete(id);
            for (const [id, receipt] of emitReceipts)
                if (receipt.expiresAt <= now)
                    emitReceipts.delete(id);
            for (const [id, tombstone] of tombstones)
                if (tombstone.expiresAt <= now)
                    tombstones.delete(id);
            for (const [id, expiresAt] of closedSessions)
                if (expiresAt <= now)
                    closedSessions.delete(id);
            if (untrackedClosureUntil <= now)
                untrackedClosureUntil = 0;
            for (const binding of bindings.values())
                if (binding.expiresAt <= now)
                    retire(binding, now);
            for (const [key, delivery] of pending) {
                if (delivery.deadlineAt <= now && !inFlight.has(key))
                    removePending(key, delivery);
            }
        }
        wf.setHandler(register, (req) => {
            updated();
            const now = Date.now();
            checkDeadline(now, req.deadlineAt);
            if (!ID_PART.test(req.bindingId) || !ID_PART.test(req.generation) || !ID_PART.test(req.operationId) ||
                (req.expectedGeneration !== undefined && req.generation !== req.expectedGeneration) ||
                req.watchId.length > MAX_WATCH_ID_LENGTH || !WATCH_ID.test(req.watchId) || !Number.isSafeInteger(req.ttlMs) || req.ttlMs < MIN_TTL_MS || req.ttlMs > MAX_TTL_MS) {
                invalid("Invalid subscription registration.");
            }
            prune(now);
            const cached = registerReceipts.get(req.operationId);
            if (cached !== undefined) {
                if (cached.bindingId !== req.bindingId || cached.generation !== req.generation)
                    invalid("Registration operation ID is already in use.");
                return cached.result;
            }
            if (req.expectedGeneration === undefined) {
                const stopped = tombstones.get(generationKey(req)) ??
                    [...tombstones.values()].find(({ operationId }) => operationId === req.operationId);
                if (stopped !== undefined) {
                    if (stopped.bindingId !== req.bindingId)
                        invalid("Registration operation ID is already in use.");
                    return { status: "stopped", id: stopped.watchId };
                }
            }
            const closedUntil = closedSessions.get(lineageKey(req.sessionId, req.firstExecutionRunId));
            if (closedUntil !== undefined && closedUntil > now) {
                return { status: "stopped", id: req.watchId };
            }
            if (req.expectedGeneration === undefined && untrackedClosureUntil > now && req.deadlineAt < untrackedClosureUntil) {
                capacity("The route recently tracked too many closed sessions; retry with a fresh deadline.");
            }
            if (registerReceipts.size >= MAX_REGISTER_RECEIPTS)
                capacity("The route's registration receipts are full.");
            const current = bindings.get(req.bindingId);
            const { bindingId, generation, operationId, watchId, sessionId, firstExecutionRunId, auth } = req;
            const recordReceipt = (result) => {
                registerReceipts.set(operationId, {
                    bindingId, generation, result, expiresAt: Math.max(now + REGISTER_RECEIPT_TTL_MS, req.deadlineAt + 1),
                });
                return result;
            };
            if (req.expectedGeneration !== undefined && current?.generation !== req.expectedGeneration) {
                return recordReceipt({ status: "stopped", id: watchId });
            }
            // Keep enough tombstone slots to retire every active binding without eviction.
            if (current === undefined &&
                (bindings.size >= MAX_BINDINGS_PER_ROUTE || bindings.size + tombstones.size >= MAX_TOMBSTONES)) {
                capacity("The route cannot hold another subscription.");
            }
            const ownerScope = ownerScopeKey(auth);
            if (current !== undefined &&
                (current.sessionId !== sessionId || current.firstExecutionRunId !== firstExecutionRunId || current.ownerScope !== ownerScope)) {
                invalid("Subscription binding ID is already in use.");
            }
            if (current !== undefined && current.generation !== generation) {
                return recordReceipt({ status: "stopped", id: watchId });
            }
            const expiresAt = now + req.ttlMs;
            const registerDeadlineAt = Math.max(current?.registerDeadlineAt ?? 0, req.deadlineAt);
            const binding = {
                ...(current ?? { bindingId, generation, operationId, watchId, sessionId, firstExecutionRunId, ownerScope, anonymous: isAnonymousAuth(auth), auth }),
                expiresAt, registerDeadlineAt,
            };
            if (utf8Length(JSON.stringify(binding)) > MAX_BINDING_BYTES)
                invalid("Subscription identity is too large.");
            bindings.set(bindingId, binding);
            return recordReceipt({ status: "active", id: binding.watchId, expiresAt });
        });
        wf.setHandler(stop, (req) => {
            updated();
            const now = Date.now();
            prune(now);
            const binding = bindings.get(req.bindingId);
            if (binding === undefined || (req.generation !== undefined && binding.generation !== req.generation)) {
                // A cancelled session can reach the route before its create activity does.
                const pending = req.reason === "session_end" ? req.pendingCreate : undefined;
                const { bindingId, generation } = req;
                if (pending !== undefined && generation !== undefined && pending.deadlineAt >= now) {
                    const until = pending.deadlineAt + 1;
                    const key = generationKey({ bindingId, generation });
                    if (!tombstones.has(key) && bindings.size + tombstones.size < MAX_TOMBSTONES) {
                        tombstones.set(key, {
                            bindingId, generation, operationId: generation, watchId: pending.watchId,
                            expiresAt: until,
                        });
                    }
                    const lKey = lineageKey(req.sessionId, req.firstExecutionRunId);
                    const nextUntil = Math.max(closedSessions.get(lKey) ?? 0, until);
                    if (closedSessions.has(lKey) || closedSessions.size < MAX_CLOSED_SESSIONS) {
                        closedSessions.set(lKey, nextUntil);
                    }
                    else {
                        untrackedClosureUntil = Math.max(untrackedClosureUntil, nextUntil);
                    }
                }
                return { stopped: false, found: false, authorized: false };
            }
            const authorized = req.reason === "session_end"
                ? binding.sessionId === req.sessionId && binding.firstExecutionRunId === req.firstExecutionRunId
                : heldByCaller(binding, req);
            if (authorized)
                retire(binding, now);
            return { stopped: authorized, found: true, authorized };
        });
        wf.setHandler(emit, (req) => {
            updated();
            const now = Date.now();
            checkDeadline(now, req.deadlineAt);
            const { occurrence } = req;
            if (typeof occurrence.id !== "string" || occurrence.id.length === 0 || utf8Length(JSON.stringify(occurrence.id)) - 2 > MAX_OCCURRENCE_ID_BYTES) {
                invalid(`Occurrence IDs must be nonempty and at most ${MAX_OCCURRENCE_ID_BYTES} bytes in JSON.`);
            }
            const prior = emitReceipts.get(occurrence.id);
            if (prior !== undefined && prior.expiresAt > now)
                return { matched: prior.matched, deduplicated: true };
            prune(now);
            if (utf8Length(JSON.stringify(occurrence.data)) > MAX_OCCURRENCE_DATA_BYTES) {
                invalid("Subscription occurrence data is too large.");
            }
            if (pending.size + bindings.size > MAX_PENDING_DELIVERIES || emitReceipts.size >= MAX_EMIT_RECEIPTS) {
                capacity("The route cannot accept another occurrence yet.");
            }
            const deliveries = [];
            let reservedBytes = pendingBytes;
            for (const binding of bindings.values()) {
                const delivery = {
                    binding, occurrence, deadlineAt: now + DEFAULT_DELIVERY_DEADLINE_MS, attempts: 0, nextAttemptAt: now,
                };
                const bytes = utf8Length(JSON.stringify(delivery)) + 64;
                reservedBytes += bytes;
                if (reservedBytes > MAX_PENDING_DELIVERY_BYTES)
                    capacity("The route's pending deliveries exceed its byte budget.");
                deliveries.push({ ...delivery, bytes });
            }
            const matched = deliveries.length > 0;
            emitReceipts.set(occurrence.id, { matched, expiresAt: Math.max(now + EMIT_RECEIPT_TTL_MS, req.deadlineAt + 1) });
            for (const delivery of deliveries)
                pending.set(deliveryKey(delivery), delivery);
            pendingBytes = reservedBytes;
            return { matched, deduplicated: false };
        });
        async function dispatch(key, delivery) {
            const { binding, occurrence, deadlineAt } = delivery;
            const remaining = deadlineAt - Date.now();
            let result = "filtered";
            if (remaining > 0) {
                try {
                    result = await wf.CancellationScope.withTimeout(Math.min(MAX_DELIVERY_ATTEMPT_MS, remaining), () => deliverActivity({ route, binding, occurrence, deadlineAt }));
                }
                catch {
                    result = "retryable";
                }
            }
            const now = Date.now();
            if (result === "retryable" && deadlineAt > now) {
                const attempts = delivery.attempts + 1;
                const backoff = Math.min(1_000 * 2 ** (attempts - 1), 60_000);
                pending.set(key, { ...delivery, attempts, nextAttemptAt: Math.min(now + backoff, deadlineAt) });
            }
            else {
                removePending(key, delivery);
                if (result === "retire") {
                    retire(binding, now);
                    for (const [queuedKey, queued] of pending) {
                        if (queued.binding.bindingId === binding.bindingId && queued.binding.generation === binding.generation) {
                            removePending(queuedKey, queued);
                        }
                    }
                }
            }
            inFlight.delete(key);
            deliveringTo.delete(binding.bindingId);
            changed += 1;
        }
        for (;;) {
            const now = Date.now();
            prune(now);
            if (bindings.size === 0 && pending.size === 0 && inFlight.size === 0 &&
                emitReceipts.size === 0 && registerReceipts.size === 0 && tombstones.size === 0 &&
                closedSessions.size === 0 && untrackedClosureUntil === 0) {
                if (wf.allHandlersFinished())
                    return;
                await wf.condition(wf.allHandlersFinished);
                continue;
            }
            if (wf.workflowInfo().continueAsNewSuggested || handledUpdates >= ROUTE_CAN_UPDATE_THRESHOLD) {
                await wf.condition(() => inFlight.size === 0 && wf.allHandlersFinished());
                prune(Date.now());
                await wf.continueAsNew({
                    ...route,
                    carry: {
                        bindings: [...bindings.values()],
                        pendingDeliveries: [...pending.values()],
                        emitReceipts: [...emitReceipts],
                        registerReceipts: [...registerReceipts],
                        tombstones: [...tombstones.values()],
                        ...(closedSessions.size > 0 && { closedSessions: [...closedSessions] }),
                        ...(untrackedClosureUntil > 0 && { untrackedClosureUntil }),
                    },
                });
            }
            let nextWake = Infinity;
            for (const [key, delivery] of pending) {
                if (inFlight.has(key))
                    continue;
                nextWake = Math.min(nextWake, delivery.deadlineAt);
                const bindingId = delivery.binding.bindingId;
                if (inFlight.size >= MAX_CONCURRENT_DELIVERIES || deliveringTo.has(bindingId))
                    continue;
                if (delivery.nextAttemptAt > now) {
                    nextWake = Math.min(nextWake, delivery.nextAttemptAt);
                    continue;
                }
                inFlight.add(key);
                deliveringTo.add(bindingId);
                void dispatch(key, delivery);
            }
            for (const entries of [bindings.values(), emitReceipts.values(), registerReceipts.values(), tombstones.values()]) {
                for (const { expiresAt } of entries)
                    nextWake = Math.min(nextWake, expiresAt);
            }
            for (const expiresAt of closedSessions.values())
                nextWake = Math.min(nextWake, expiresAt);
            if (untrackedClosureUntil > 0)
                nextWake = Math.min(nextWake, untrackedClosureUntil);
            const observed = changed;
            const stateChanged = () => changed !== observed;
            if (nextWake === Infinity)
                await wf.condition(stateChanged);
            else
                await wf.condition(stateChanged, Math.max(1, nextWake - Date.now()));
        }
    };
}
