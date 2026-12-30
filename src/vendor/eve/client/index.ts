// Copied from vercel/eve@c01bd20f4cd7, packages/eve/src/client/index.ts.
// Copyright 2026 Vercel, Inc. Apache-2.0; see src/vendor/eve/LICENSE. teve changed the import paths and backported replaceSession from vercel/eve#8049.
export { SessionStore } from "./session-store.js";
export { Client } from "./client.js";
export { AgentInfoResponseError } from "./agent-info-error.js";
export { HealthResponseError } from "./health-response-error.js";
export { EveError } from "../shared/eve-error.js";
export {
  ClientError,
  ClientSessionStrandedError,
  type ClientErrorCode,
} from "./client-error.js";
export { SessionFailedError, TurnFailedError } from "./recorded-failure-error.js";
export { SessionNotActiveError } from "../../../channels/shims/channel.js";
export { conversationOf } from "./conversation.js";
export { agentCallActivity } from "./conversation-state.js";
export {
  transcriptOf,
  type TranscriptData,
  type TranscriptMessage,
  type TranscriptOptions,
} from "./transcript.js";

export type {
  AgentCallActivity,
  AgentCallDelivery,
  AgentCallSession,
  AgentObservation,
  AgentObservationReason,
  FollowAgents,
  FollowedChild,
  ConversationAgentSession,
  ConversationState,
} from "./conversation-state.js";
export type {
  MessageContent,
  MessageFilePart,
  MessagePart,
  MessageTextPart,
} from "../shared/message-content.js";
export { MAX_MESSAGE_PARTS } from "../shared/message-content.js";
export type { ClientAgentSession } from "./agent-session.js";
export type { ClientSession } from "./session.js";
export type {
  ClientSessions,
  CreatedClientSession,
  CreatedIdleClientSession,
} from "./sessions.js";

export type {
  CustomDataEvent,
  ReplaceSessionOptions,
  SessionStoreCallbacks,
  SessionStoreInit,
  SessionStoreSnapshot,
  SessionStoreStatus,
  PrepareSend,
} from "./session-store.js";
export type { AppDataMap } from "../protocol/session-projection/public-view.js";

export type {
  AgentInfoEntry,
  AgentInfoChannelEntry,
  AgentInfoChannels,
  AgentInfoConnectionEntry,
  AgentInfoDynamicResolverEntry,
  AgentInfoHookEntry,
  AgentInfoInstructions,
  AgentInfoInstructionsEntry,
  AgentInfoResult,
  AgentInfoRemoteAgentEntry,
  AgentInfoSandboxEntry,
  AgentInfoScheduleEntry,
  AgentInfoSkillEntry,
  AgentInfoSource,
  AgentInfoSubagentEntry,
  AgentInfoToolEntry,
  AgentInfoTools,
  ClientAuth,
  ClientOptions,
  ClientRedirectPolicy,
  CreateSessionOptions,
  HeadersValue,
  HealthResult,
  RespondTurnOptions,
  SendTurnInput,
  SendTurnOptions,
  SendTurnPayload,
  SessionSnapshot,
  ClientSessionState,
  ReconnectOptions,
  TokenValue,
  TurnMode,
} from "./types.js";

export type {
  EveDataPart,
  EveInteractionPart,
  EveMessage,
  EveMessageMetadata,
  EveMessagePart,
  EveToolPart,
} from "./message-types.js";

export type {
  SessionEvent,
  SessionEventMeta,
  SessionStreamEvent,
} from "../protocol/session-event.js";
export { endsTurn } from "./session-utils.js";

export type { AskedCall } from "../protocol/session-projection/reader.js";
export { isAnswer, parseAnswer, parseAnswers } from "../shared/input.js";

export type { AgentInfoMemoryEntry } from "./types.js";
