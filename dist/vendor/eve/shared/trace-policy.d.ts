import { type ChannelAudience } from "./channel-audience.js";
import type { ConversationContext, ConversationEnvironment } from "../context/conversation-context.js";
export type InstrumentationDecision = {
    readonly action: "drop";
} | {
    readonly action: "record";
    readonly recordInputs: boolean;
    readonly recordOutputs: boolean;
    readonly explicitContentAudience?: ChannelAudience;
};
export declare const DROP_INSTRUMENTATION: InstrumentationDecision;
export interface InstrumentationContentContext {
    readonly audience: ChannelAudience;
    readonly environment: ConversationEnvironment;
}
/**
 * What a {@link TraceCapturePolicy} receives: the agent name and the conversation's channel,
 * audience, environment, and principal type.
 */
export type TraceCaptureContext = {
    readonly agentName: string;
} & ConversationContext;
/** Whether to emit a trace and, when emitting, whether to record model inputs and outputs. */
export type TracePolicyDecision = {
    readonly emit: false;
} | {
    readonly emit: true;
    readonly recordInputs: boolean;
    readonly recordOutputs: boolean;
};
/**
 * Decides per conversation whether to emit traces and record content. `true` emits and records
 * content only for public audiences or in development; `false` drops the trace.
 */
export type TraceCapturePolicy = (trace: TraceCaptureContext) => TracePolicyDecision | boolean;
export interface TraceContentCeiling {
    readonly recordInputs: boolean;
    readonly recordOutputs: boolean;
}
export interface ForwardedTraceAssertion {
    readonly ceiling: TraceContentCeiling;
    readonly originAudience: ChannelAudience;
}
export declare const FAIL_CLOSED_FORWARDED_TRACE_ASSERTION: ForwardedTraceAssertion;
interface ResolvedForwardedTraceState {
    readonly decision?: InstrumentationDecision;
    readonly forwardedTracePolicy?: ForwardedTraceAssertion;
    readonly traceFlags: number;
}
interface ForwardedTraceSeedState {
    readonly decision?: unknown;
    readonly forwardedTracePolicy?: unknown;
    readonly traceFlags: number;
}
export declare function isSampledTrace(context: {
    readonly traceFlags: number;
}): boolean;
export declare function shouldCaptureInstrumentationContent(context: InstrumentationContentContext): boolean;
export declare function shouldSuppressGatewayTranscripts(decision: InstrumentationDecision | TraceContentCeiling): boolean;
export declare function readInstrumentationDecision(value: unknown): InstrumentationDecision | undefined;
export declare function intersectInstrumentationDecisions(left: InstrumentationDecision, right: InstrumentationDecision): InstrumentationDecision;
export declare function applyAudienceCeiling(decision: InstrumentationDecision, context: InstrumentationContentContext): InstrumentationDecision;
export declare function resolveTracePolicy(policy: TraceCapturePolicy | undefined, trace: TraceCaptureContext, onError?: (error: unknown) => void): InstrumentationDecision;
export declare function resolveTracePolicyDecision(decision: TracePolicyDecision | boolean, context: {
    readonly audience: TraceCaptureContext["audience"];
    readonly environment: TraceCaptureContext["environment"];
}): InstrumentationDecision;
export declare function decisionToTraceContentCeiling(value: unknown): TraceContentCeiling | undefined;
export declare function traceContentCeilingToDecision(ceiling: TraceContentCeiling): InstrumentationDecision;
export declare function formatTraceContentCeiling(ceiling: TraceContentCeiling): string;
export declare function defaultContentCapture(context: InstrumentationContentContext, ceiling: TraceContentCeiling | undefined): TraceContentCeiling;
export declare function applyLiveDeliveryAudienceCeiling(decision: InstrumentationDecision, liveAudience: ChannelAudience, forwardedTracePolicy: ForwardedTraceAssertion | undefined, environment: InstrumentationContentContext["environment"]): InstrumentationDecision;
export declare function readForwardedTraceAssertion(value: unknown): ForwardedTraceAssertion | undefined;
export declare function resolveForwardedTraceSeed(seed: ForwardedTraceSeedState | undefined, fallbackPolicy?: ForwardedTraceAssertion): ResolvedForwardedTraceState | undefined;
export {};
