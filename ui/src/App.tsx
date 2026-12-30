import { useState } from "react";
import { ArrowUpRightIcon, MessageSquareIcon, PlusIcon } from "lucide-react";
import type {
  EveInteractionPart,
  EveMessage,
  EveMessagePart,
  EveToolPart,
} from "../../src/vendor/eve/client/message-types.ts";
import { signInEndedText } from "../../src/vendor/eve/channel/sign-in.ts";
import { activeTurn } from "../../src/vendor/eve/protocol/session-projection/public-view.ts";
import { displayProperName } from "../../src/vendor/eve/protocol/session-projection/display-name.ts";
import { RELAY_ID_PREFIX } from "../../src/execution/tasks/types.ts";
import { useTeveAgent } from "../../src/react.ts";
import {
  Conversation,
  ConversationContent,
  ConversationEmptyState,
  ConversationScrollButton,
} from "@/components/ai-elements/conversation";
import { Message, MessageContent, MessageResponse } from "@/components/ai-elements/message";
import {
  PromptInput,
  PromptInputBody,
  PromptInputFooter,
  type PromptInputMessage,
  PromptInputSubmit,
  PromptInputTextarea,
} from "@/components/ai-elements/prompt-input";
import { Tool, ToolContent, ToolHeader, ToolInput, ToolOutput } from "@/components/ai-elements/tool";
import { Button, buttonVariants } from "@/components/ui/button";
import { ApprovalCard } from "./ApprovalCard.tsx";
import { ClientToolCard } from "./ClientToolCard.tsx";
import { readSessionStorage, writeSessionStorage } from "./session-storage.ts";

type Agent = ReturnType<typeof useTeveAgent>;
type Question = NonNullable<EveToolPart["interaction"]>;

const toolState = (part: EveToolPart) => {
  if (part.state === "streaming") return "input-streaming" as const;
  if (part.state === "completed") return "output-available" as const;
  if (part.state === "failed" || part.state === "rejected" || part.state === "cancelled") return "output-error" as const;
  return "input-available" as const;
};

function QuestionCard({ question, agent }: { question: Question; agent: Agent }) {
  const open = question.status === "open";
  const options = question.request.options ?? [];
  const answer = question.answer?.optionId ?? question.answer?.text;
  return (
    <div className="mb-4 rounded-md border p-4">
      {question.interactionId.startsWith(RELAY_ID_PREFIX) && <p className="mb-1 text-muted-foreground text-xs">{question.request.title}</p>}
      <p className="font-medium text-sm">{question.request.prompt}</p>
      {options.length > 0 ? (
        <div className="mt-3 flex flex-wrap gap-2">
          {options.map((option) => (
            <Button
              disabled={!open}
              key={option.id}
              onClick={() => void agent.respond([{ interactionId: question.interactionId, optionId: option.id }])}
              size="sm"
              title={option.description}
              variant={answer === option.id || answer === option.label ? "default" : "outline"}
            >
              {option.label}
            </Button>
          ))}
        </div>
      ) : null}
      <p className="mt-3 text-muted-foreground text-xs">
        {open ? question.request.allowFreeform === false ? "Pick an option." : "Type your answer below." : answer ? `Answered: ${answer}` : "No longer waiting."}
      </p>
    </div>
  );
}

function SignInCard({ part, agent }: { part: EveInteractionPart; agent: Agent }) {
  const signIn = part.request.signIn;
  const open = part.status === "open";
  const name = signIn?.displayName ?? displayProperName(signIn?.name ?? "the service");
  return (
    <div className="mb-4 flex flex-wrap items-center justify-between gap-3 rounded-md border p-4">
      <div className="min-w-0">
        {part.interactionId.startsWith(RELAY_ID_PREFIX) && <p className="mb-1 text-muted-foreground text-xs">{part.request.title}</p>}
        <p className="font-medium text-sm">
          {open
            ? `Connect ${name}`
            : signInEndedText({ displayName: name, outcome: part.outcome ?? "abandoned", reason: part.reason })}
        </p>
        {open ? (
          <p className="mt-1 text-muted-foreground text-xs">
            {signIn?.instructions ?? `Authorize ${name} in your browser to continue.`}
          </p>
        ) : null}
        {open && signIn?.userCode ? (
          <p className="mt-2 text-muted-foreground text-xs">
            Code <code className="rounded border px-1.5 py-0.5 font-mono text-foreground">{signIn.userCode}</code>
          </p>
        ) : null}
      </div>
      {open && part.interactionId.startsWith(RELAY_ID_PREFIX) && (
        <Button size="sm" variant="outline" onClick={() => void agent.respond([{ interactionId: part.interactionId, optionId: "decline" }])}>
          Decline
        </Button>
      )}
      {open && signIn?.url ? (
        <a className={buttonVariants({ size: "sm" })} href={signIn.url} rel="noopener noreferrer" target="_blank">
          Connect {name}
          <ArrowUpRightIcon />
        </a>
      ) : null}
    </div>
  );
}

function Part({ part, agent }: { part: EveMessagePart; agent: Agent }) {
  if (part.type === "text") return <MessageResponse>{part.text}</MessageResponse>;
  if (part.type === "interaction") {
    if (part.request.kind === "sign-in") return <SignInCard agent={agent} part={part} />;
    if (part.request.kind === "question") return <QuestionCard agent={agent} question={part} />;
    if (String(part.request.kind) === "client-tool") return <ClientToolCard key={part.interactionId} agent={agent} interaction={part} />;
    return part.request.kind === "approval" || part.request.kind === "budget" ? <ApprovalCard input={part.call?.input} interaction={part} respond={agent.respond}
      sourceName={part.interactionId.startsWith(RELAY_ID_PREFIX) ? part.request.title : undefined} /> : null;
  }
  if (part.type !== "tool") return null;
  if (part.interaction?.request.kind === "question") return <QuestionCard agent={agent} question={part.interaction} />;
  const approval = part.interaction?.request.kind === "approval" ? part.interaction : undefined;
  return (
    <>
      {approval && <ApprovalCard input={part.input} interaction={approval} respond={agent.respond} />}
      {approval?.status !== "open" && (
        <Tool>
          <ToolHeader state={toolState(part)} toolName={part.name} />
          <ToolContent>
            <ToolInput input={part.state === "streaming" ? part.inputText : part.input} />
            <ToolOutput errorText={part.error?.message} output={part.output === undefined ? undefined : JSON.stringify(part.output, null, 2)} />
          </ToolContent>
        </Tool>
      )}
    </>
  );
}

const openQuestion = (messages: readonly EveMessage[]): Question | undefined =>
  messages
    .at(-1)
    ?.parts.flatMap((part) => {
      const interaction = part.type === "interaction" ? part : part.type === "tool" ? part.interaction : undefined;
      return interaction?.request.kind === "question" && interaction.status === "open" &&
        interaction.request.allowFreeform !== false ? [interaction] : [];
    })
    .at(-1);

export default function App() {
  const sessionKey = "teve:dev-session";
  const [sessionId] = useState(() => readSessionStorage(sessionKey));
  const agent = useTeveAgent({
    ...(sessionId !== undefined && { initialSession: { sessionId, streamIndex: 0 }, resume: true }),
    onSessionChange: (session) => writeSessionStorage(sessionKey, session?.sessionId),
  });
  const busy = agent.status !== "idle" || activeTurn(agent.view) !== undefined;
  const waiting = openQuestion(agent.messages);

  const submit = ({ text }: PromptInputMessage) => {
    const message = text.trim();
    if (message === "") return;
    if (waiting) void agent.respond([{ interactionId: waiting.interactionId, text: message }]);
    else void agent.send(message);
  };

  return (
    <div className="mx-auto flex h-dvh max-w-3xl flex-col px-4">
      <header className="flex items-center justify-between py-3">
        <div className="flex items-center gap-2">
          <span className={`size-2 rounded-full ${busy ? "animate-pulse bg-amber-500" : "bg-emerald-500"}`} />
          <h1 className="font-medium text-sm">teve dev</h1>
          {agent.session?.sessionId ? (
            <code className="text-muted-foreground text-xs">{agent.session.sessionId}</code>
          ) : null}
        </div>
        <Button onClick={() => agent.newSession()} size="sm" variant="outline">
          <PlusIcon />
          New chat
        </Button>
      </header>

      {agent.error ? (
        <p className="mb-2 rounded-md border border-destructive/40 bg-destructive/5 px-3 py-2 text-destructive text-sm">
          {agent.error.message}
        </p>
      ) : null}

      <Conversation className="min-h-0 flex-1">
        <ConversationContent>
          {agent.messages.length === 0 ? (
            <ConversationEmptyState
              description="Send a message to start a session with your agent."
              icon={<MessageSquareIcon className="size-8" />}
              title="No messages yet"
            />
          ) : (
            agent.messages.map((message) => (
              <Message from={message.role} key={message.id}>
                <MessageContent>
                  {message.parts.map((part, index) => (
                    <Part
                      agent={agent}
                      key={("interactionId" in part && part.interactionId) || ("id" in part && part.id) || ("callId" in part && part.callId) || index}
                      part={part}
                    />
                  ))}
                </MessageContent>
              </Message>
            ))
          )}
        </ConversationContent>
        <ConversationScrollButton />
      </Conversation>

      <PromptInput className="mb-4" onSubmit={submit}>
        <PromptInputBody>
          <PromptInputTextarea placeholder={waiting ? "Type your answer" : "Message your agent"} />
        </PromptInputBody>
        <PromptInputFooter className="justify-end">
          <PromptInputSubmit status={busy ? "streaming" : "ready"} onStop={() => void agent.cancel()} />
        </PromptInputFooter>
      </PromptInput>
    </div>
  );
}
