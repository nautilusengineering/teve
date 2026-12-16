export { DELIVER_EVENT_UPDATE, STOP_SUBSCRIPTION_TOOL_NAME, SUBSCRIBE_TOOL_NAME, SUBSCRIPTION_ROUTE_WORKFLOW, } from "./subscriptions/types.js";
export const SESSION_WORKFLOW = "agentSession";
export const OCCURRENCE_WORKFLOW = "scheduleOccurrence";
export const FIXED_SCHEDULE_WORKFLOW = "fixedSchedule";
/** Older clients send a message with this signal. `sendMessage` uses `MESSAGE_UPDATE`. */
export const MESSAGE_SIGNAL = "message";
export const MESSAGE_UPDATE = "sendMessage";
export const ANSWER_UPDATE = "answerQuestion";
export const RESPOND_UPDATE = "respond";
export const PENDING_INTERACTIONS_QUERY = "pendingInteractions";
export const CLAIM_TOOL_UPDATE = "claimTool";
export const SUBMIT_TOOL_RESULT_UPDATE = "submitToolResult";
export const CANCEL_UPDATE = "cancelTurn";
export const CLEAR_UPDATE = "clearSession";
export const SIGN_IN_UPDATE = "completeSignIn";
export const MESSAGES_QUERY = "messages";
export const SANDBOX_STATE_QUERY = "sandboxState";
export const OPEN_QUESTION_QUERY = "openQuestion";
export const READ_FROM_QUERY = "readFrom";
export const EVENTS_QUERY = "events";
export const STREAM_ITEMS_QUERY = "streamItems";
export const CLAUDE_TRANSCRIPT_SIGNAL = "claudeTranscript";
export const EAGER_TOOL_CALL_SIGNAL = "teve.eagerToolCall";
export const CLAUDE_TOOL_UPDATE = "claudeTool";
export const CLAUDE_SESSION_QUERY = "claudeSession";
export const CLAUDE_CALL_QUERY = "claudeCall";
export const EVENTS_TOPIC = "events";
export const MODEL_TOPIC = "model";
/** The `type` of the part that a retried model call publishes on `MODEL_TOPIC` before it streams again. */
export const MODEL_RESTART = "restart";
export const CACHE_TOPIC = "cache";
export const DEFAULT_TASK_QUEUE = "teve";
export const REPLY_TEXT_PLACEHOLDER = "{text}";
export const workflowIdOfSession = (agent, session) => `teve:${agent}:${session}`;
export const sessionNameOfWorkflowId = (workflowId, agent) => {
    const prefix = `teve:${agent}:`;
    return workflowId.startsWith(prefix) ? workflowId.slice(prefix.length) : workflowId;
};
export const TASK_WORKFLOW_PREFIX = "teve:task:";
export const taskWorkflowId = (parentRunId, childId) => `${TASK_WORKFLOW_PREFIX}${parentRunId}:${childId}`;
export const isDelegatedWorkflowId = (workflowId) => workflowId?.startsWith(TASK_WORKFLOW_PREFIX) === true;
export const replyMessageId = (id) => `${id}:reply`;
export const turnIdOf = (number) => `turn_${number}`;
export const STRUCTURED_OUTPUTS = ["reply-tool", "provider"];
export const MAX_TOOL_RESULT_CHARS = 45_000;
/** Without external storage, reserve room for other session state in the 2 MiB Continue-As-New payload. */
export const CLAUDE_TRANSCRIPT_LIMIT_BYTES = 1024 * 1024;
export const CLAUDE_TRANSCRIPT_STORED_LIMIT_BYTES = 8 * 1024 * 1024;
export const DYNAMIC_FRAME_QUERY = "teve.dynamic.frame.v1";
