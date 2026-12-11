import type { JSONValue } from "ai";
import type { ToolAnswer, ToolQuestion, ToolQuestionOption } from "./define.js";
import { utf8Length } from "./shared.js";

export const WORKFLOW_TOOL_MAX_ENTRIES = 64;
export const WORKFLOW_TOOL_MAX_BYTES = 256 * 1024;

export type WorkflowToolJournalEntry =
  | { kind: "step"; name: string; output: JSONValue }
  | { kind: "ask"; answer: ToolAnswer }
  | { kind: "sleep"; result: { waitedSeconds?: number; interrupted?: boolean } };

export type WorkflowToolSuspendRequest =
  | { kind: "ask"; question: ToolQuestion }
  | { kind: "sleep"; ms: number };

export interface WorkflowToolState {
  entries: WorkflowToolJournalEntry[];
}

export interface WorkflowToolSuspendResult {
  suspend: WorkflowToolSuspendRequest;
  entries: WorkflowToolJournalEntry[];
}

const VALID_DISPLAYS = new Set(["confirmation", "select", "text"]);
const VALID_STYLES = new Set(["primary", "danger", "default"]);

export function validateToolQuestion(value: ToolQuestion): ToolQuestion {
  if (value === null || typeof value !== "object" || Array.isArray(value)) {
    throw new Error("ctx.ask(question) requires a question object.");
  }
  if (typeof value.prompt !== "string" || value.prompt.trim() === "") {
    throw new Error("ctx.ask(question) requires a non-empty prompt string.");
  }
  if (value.title !== undefined && typeof value.title !== "string") {
    throw new Error("ctx.ask(question): title must be a string.");
  }
  if (value.display !== undefined && !VALID_DISPLAYS.has(value.display)) {
    throw new Error('ctx.ask(question): display must be "confirmation", "select", or "text".');
  }
  if (value.allowFreeform !== undefined && typeof value.allowFreeform !== "boolean") {
    throw new Error("ctx.ask(question): allowFreeform must be a boolean.");
  }
  let options: ToolQuestionOption[] | undefined;
  if (value.options !== undefined) {
    if (!Array.isArray(value.options) || value.options.length === 0) {
      throw new Error("ctx.ask(question): options must be a non-empty array when provided.");
    }
    const ids = new Set<string>();
    options = value.options.map((option, index) => {
      if (option === null || typeof option !== "object" || Array.isArray(option)) {
        throw new Error(`ctx.ask(question): options[${index}] must be an object.`);
      }
      if (typeof option.id !== "string" || option.id.trim() === "") {
        throw new Error(`ctx.ask(question): options[${index}].id must be a non-empty string.`);
      }
      if (typeof option.label !== "string" || option.label.trim() === "") {
        throw new Error(`ctx.ask(question): options[${index}].label must be a non-empty string.`);
      }
      if (ids.has(option.id)) {
        throw new Error(`ctx.ask(question): duplicate option id "${option.id}".`);
      }
      if (option.description !== undefined && typeof option.description !== "string") {
        throw new Error(`ctx.ask(question): options[${index}].description must be a string.`);
      }
      if (option.style !== undefined && !VALID_STYLES.has(option.style)) {
        throw new Error(`ctx.ask(question): options[${index}].style must be "primary", "danger", or "default".`);
      }
      ids.add(option.id);
      return {
        id: option.id,
        label: option.label,
        ...(option.description !== undefined && { description: option.description }),
        ...(option.style !== undefined && { style: option.style }),
      };
    });
  }
  if (value.initialOptionId !== undefined) {
    if (typeof value.initialOptionId !== "string" || value.initialOptionId.trim() === "") {
      throw new Error("ctx.ask(question): initialOptionId must be a non-empty string.");
    }
    if (value.display === "select" && !(options ?? []).some((option) => option.id === value.initialOptionId)) {
      throw new Error(`ctx.ask(question): initialOptionId "${value.initialOptionId}" does not match any option.`);
    }
  }
  return {
    prompt: value.prompt,
    ...(value.title !== undefined && { title: value.title }),
    ...(value.display !== undefined && { display: value.display }),
    ...(value.allowFreeform !== undefined && { allowFreeform: value.allowFreeform }),
    ...(options !== undefined && { options }),
    ...(value.initialOptionId !== undefined && { initialOptionId: value.initialOptionId }),
  };
}

export function normalizeJournalJson(value: unknown, label: string): JSONValue {
  if (value === undefined) return null;
  let serialized: string | undefined;
  try {
    serialized = JSON.stringify(value);
  } catch {
  }
  if (serialized === undefined) {
    throw new Error(`${label} must be JSON-serializable.`);
  }
  return JSON.parse(serialized) as JSONValue;
}

export function assertWorkflowToolBudget(entries: readonly WorkflowToolJournalEntry[]): void {
  if (entries.length > WORKFLOW_TOOL_MAX_ENTRIES) {
    throw new Error(`Workflow tool exceeded its limit of ${WORKFLOW_TOOL_MAX_ENTRIES} durable steps and interactions.`);
  }
  if (utf8Length(JSON.stringify(entries)) > WORKFLOW_TOOL_MAX_BYTES) {
    throw new Error(`Workflow tool journal exceeded its ${WORKFLOW_TOOL_MAX_BYTES / 1024} KiB state limit.`);
  }
}
