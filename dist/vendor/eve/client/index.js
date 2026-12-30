// Copied from vercel/eve@c01bd20f4cd7, packages/eve/src/client/index.ts.
// Copyright 2026 Vercel, Inc. Apache-2.0; see src/vendor/eve/LICENSE. teve changed the import paths and backported replaceSession from vercel/eve#8049.
export { SessionStore } from "./session-store.js";
export { Client } from "./client.js";
export { AgentInfoResponseError } from "./agent-info-error.js";
export { HealthResponseError } from "./health-response-error.js";
export { EveError } from "../shared/eve-error.js";
export { ClientError, ClientSessionStrandedError, } from "./client-error.js";
export { SessionFailedError, TurnFailedError } from "./recorded-failure-error.js";
export { SessionNotActiveError } from "../../../channels/shims/channel.js";
export { conversationOf } from "./conversation.js";
export { agentCallActivity } from "./conversation-state.js";
export { transcriptOf, } from "./transcript.js";
export { MAX_MESSAGE_PARTS } from "../shared/message-content.js";
export { endsTurn } from "./session-utils.js";
export { isAnswer, parseAnswer, parseAnswers } from "../shared/input.js";
