import { ContextKey } from "./key.js";
import { normalizeInstrumentationChannelKind } from "../shared/instrumentation-channel-kind.js";
import { isNonEmptyString } from "../shared/guards.js";
import { normalizeChannelAudience } from "../shared/channel-audience.js";
export const CONVERSATION_SPACE_TYPES = ["direct", "shared"];
const MAX_SPACE_ID_LENGTH = 512;
function readSpaceId(value) {
    if (typeof value !== "string")
        return undefined;
    const id = value.trim();
    // oxlint-disable-next-line no-control-regex -- Space IDs key storage and must not contain controls.
    if (id.length === 0 || id.length > MAX_SPACE_ID_LENGTH || /[\u0000-\u001f\u007f]/u.test(id)) {
        return undefined;
    }
    return id;
}
export function normalizeConversationSpace(value) {
    if (typeof value !== "object" || value === null || Array.isArray(value))
        return undefined;
    const candidate = value;
    const id = readSpaceId(candidate.id);
    const type = candidate.type;
    if (id === undefined ||
        typeof type !== "string" ||
        !CONVERSATION_SPACE_TYPES.includes(type)) {
        return undefined;
    }
    const workspaceId = readSpaceId(candidate.workspaceId);
    const visibility = candidate.visibility === "public" || candidate.visibility === "private"
        ? candidate.visibility
        : undefined;
    return {
        id,
        type: type,
        ...(visibility !== undefined && { visibility }),
        ...(workspaceId !== undefined && { workspaceId }),
    };
}
export const UNKNOWN_CONVERSATION_CONTEXT = {
    audience: "unknown",
    channel: { kind: "unknown" },
    environment: "production",
    principalType: "anonymous",
};
export function resolveConversationContext(stored, fallback, options = {}) {
    if (stored !== undefined) {
        return !options.forwardedOverridesStored || fallback.forwardedTracePolicy === undefined
            ? stored
            : { ...stored, audience: fallback.forwardedTracePolicy.originAudience };
    }
    return {
        ...UNKNOWN_CONVERSATION_CONTEXT,
        audience: fallback.forwardedTracePolicy?.originAudience ?? "unknown",
        channel: {
            kind: normalizeInstrumentationChannelKind(fallback.channelKind),
        },
        environment: fallback.environment,
        principalType: fallback.principalType ?? "anonymous",
    };
}
export const ConversationContextKey = new ContextKey("eve.conversation", {
    codec: {
        serialize: (value) => value,
        deserialize: (data) => {
            if (typeof data !== "object" || data === null || Array.isArray(data)) {
                return UNKNOWN_CONVERSATION_CONTEXT;
            }
            const conversation = normalizeConversationContext(data);
            if (conversation === undefined) {
                return UNKNOWN_CONVERSATION_CONTEXT;
            }
            return conversation;
        },
    },
});
export function normalizeConversationContext(value) {
    if (typeof value !== "object" || value === null || Array.isArray(value))
        return undefined;
    const candidate = value;
    const channel = normalizeConversationChannel(candidate.channel);
    const environment = candidate.environment;
    const principalType = candidate.principalType;
    if (channel === undefined ||
        (environment !== "development" && environment !== "preview" && environment !== "production") ||
        !isNonEmptyString(principalType)) {
        return undefined;
    }
    const space = normalizeConversationSpace(candidate.space);
    return {
        audience: normalizeChannelAudience(candidate.audience),
        channel,
        environment,
        principalType,
        ...(space !== undefined && { space }),
    };
}
function normalizeConversationChannel(value) {
    if (typeof value !== "object" || value === null || Array.isArray(value))
        return undefined;
    const candidate = value;
    const kind = normalizeInstrumentationChannelKind(typeof candidate.kind === "string" ? candidate.kind : undefined);
    return {
        kind,
        name: isNonEmptyString(candidate.name) ? candidate.name : undefined,
    };
}
