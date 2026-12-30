import { useId, useState } from "react";
import type { Answer } from "../../src/vendor/eve/protocol/session-events/families/response.ts";
import type { Interaction } from "../../src/vendor/eve/protocol/session-projection/tables.ts";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";

const outcomeText = {
  accepted: "Approved",
  declined: "Denied",
  expired: "Expired",
  interrupted: "Cancelled",
  withdrawn: "Withdrawn",
} as const;

export function ApprovalCard({
  interaction, input, respond, sourceName,
}: {
  interaction: Interaction;
  input?: unknown;
  sourceName?: string;
  respond: (answers: readonly Answer[]) => Promise<unknown>;
}) {
  const [note, setNote] = useState("");
  const [submission, setSubmission] = useState<"sending" | "sent">();
  const [error, setError] = useState<string>();
  const noteId = useId();
  const promptId = useId();
  const open = interaction.status === "open";
  const disabled = submission !== undefined;
  const details = input === undefined ? undefined : JSON.stringify(input, null, 2);
  const summary = details !== undefined && details.length > 2_000 ? `${details.slice(0, 2_000)}…` : details;
  const status = outcomeText[interaction.outcome as keyof typeof outcomeText] ?? "Closed";

  const submit = async (optionId: string) => {
    if (!open || disabled) return;
    setError(undefined);
    setSubmission("sending");
    try {
      await respond([{
        interactionId: interaction.interactionId,
        optionId,
        ...(optionId === "deny" && note.trim() && { text: note.trim() }),
      }]);
      setSubmission("sent");
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "The response could not be sent.");
      setSubmission(undefined);
    }
  };

  return (
    <section aria-labelledby={promptId} className="mb-4 rounded-md border p-4">
      {sourceName && <p className="mb-1 text-muted-foreground text-xs">{sourceName}</p>}
      <p className="font-medium text-sm" id={promptId}>{interaction.request.prompt}</p>
      {open ? (
        <>
          {summary && (
            <pre className="mt-2 max-h-40 overflow-auto whitespace-pre-wrap break-all rounded-md bg-muted px-3 py-2 font-mono text-xs">
              {summary}
            </pre>
          )}
          {interaction.request.kind === "approval" && <div className="mt-3 flex flex-col gap-1.5">
            <label className="text-muted-foreground text-xs" htmlFor={noteId}>Denial note (optional)</label>
            <Input disabled={disabled} id={noteId} maxLength={1024} onChange={(event) => setNote(event.target.value)} value={note} />
          </div>}
          <div className="mt-3 flex flex-wrap gap-2">
            {interaction.request.options?.map((option) => (
              <Button
                disabled={disabled}
                key={option.id}
                onClick={() => void submit(option.id)}
                size="sm"
                type="button"
                variant={option.style === "danger" ? "destructive" : "default"}
              >
                {option.label}
              </Button>
            ))}
          </div>
          {submission && (
            <p className="mt-2 text-muted-foreground text-xs" role="status">
              {submission === "sending" ? "Sending response…" : "Response submitted."}
            </p>
          )}
          {error && <p className="mt-2 text-destructive text-xs" role="alert">{error}</p>}
        </>
      ) : (
        <p className="mt-2 text-muted-foreground text-xs">{status}{interaction.answer?.text ? ` · ${interaction.answer.text}` : ""}</p>
      )}
    </section>
  );
}
