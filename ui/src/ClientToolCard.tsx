import { useEffect, useId, useRef, useState } from "react";
import { createToolClaim, type useTeveAgent } from "../../src/react.ts";
import type { ClientToolResult, PendingInteraction } from "../../src/http-client.ts";
import type { Interaction } from "../../src/vendor/eve/protocol/session-projection/reader.ts";
import { Button } from "@/components/ui/button";
import { Textarea } from "@/components/ui/textarea";
import { readSessionStorage, writeSessionStorage } from "./session-storage.ts";

type ClientToolActions = Pick<ReturnType<typeof useTeveAgent>, "pendingInteractions" | "claimTool" | "submitToolResult">;

const unavailable = {
  claimed: "Another client claimed this tool.",
  expired: "Expired",
  closed: "This client tool is no longer available.",
} as const;

type Unavailable = keyof typeof unavailable;

const outcomeText = {
  accepted: "Result received",
  failed: "Error received",
  expired: "Expired",
  interrupted: "Cancelled",
  withdrawn: "Withdrawn",
} as const;

export function ClientToolCardContent({
  interaction, pending, entry, onChange, onSubmit, submission, error, blocked,
}: {
  interaction: Interaction;
  pending?: PendingInteraction;
  entry: string;
  onChange: (entry: string) => void;
  onSubmit: (mode: "output" | "error") => void;
  submission?: "sending" | "sent";
  error?: string;
  blocked?: Unavailable;
}) {
  const promptId = useId();
  const entryId = useId();
  const open = interaction.status === "open";
  return (
    <section aria-labelledby={promptId} className="mb-4 rounded-md border p-4">
      <p className="font-medium text-sm" id={promptId}>{interaction.request.prompt}</p>
      {open && pending && blocked === undefined ? (
        <>
          <details className="mt-2 text-xs">
            <summary className="cursor-pointer text-muted-foreground">Arguments and result schema</summary>
            <pre className="mt-2 max-h-40 overflow-auto whitespace-pre-wrap break-all rounded-md bg-muted px-3 py-2 font-mono">
              {JSON.stringify({ arguments: pending.input, outputSchema: pending.outputSchema }, null, 2)}
            </pre>
          </details>
          <div className="mt-3 flex flex-col gap-1.5">
            <label className="text-muted-foreground text-xs" htmlFor={entryId}>JSON result or error message</label>
            <Textarea disabled={submission !== undefined} id={entryId} maxLength={65536} onChange={(event) => onChange(event.target.value)} value={entry} />
          </div>
          <div className="mt-3 flex flex-wrap gap-2">
            <Button disabled={submission !== undefined || !entry.trim()} onClick={() => onSubmit("output")} size="sm" type="button">
              Submit result
            </Button>
            <Button disabled={submission !== undefined || !entry.trim()} onClick={() => onSubmit("error")} size="sm" type="button" variant="outline">
              Report error
            </Button>
          </div>
          {submission && <p className="mt-2 text-muted-foreground text-xs" role="status">
            {submission === "sending" ? "Submitting…" : "Result submitted."}
          </p>}
        </>
      ) : null}
      {open && blocked && <p className="mt-2 text-muted-foreground text-xs" role="status">{unavailable[blocked]}</p>}
      {open && error && <p className="mt-2 text-destructive text-xs" role="alert">{error}</p>}
      {!open && <p className="mt-2 text-muted-foreground text-xs">
        {outcomeText[interaction.outcome as keyof typeof outcomeText] ?? "Closed"}
      </p>}
    </section>
  );
}

export function ClientToolCard({ interaction, agent }: { interaction: Interaction; agent: ClientToolActions }) {
  const [pending, setPending] = useState<PendingInteraction>();
  const [entry, setEntry] = useState("");
  const [submission, setSubmission] = useState<"sending" | "sent">();
  const [error, setError] = useState<string>();
  const [blocked, setBlocked] = useState<Unavailable>();
  const active = useRef<AbortController>(undefined);
  const { interactionId } = interaction;
  const claimKey = `teve:client-tool-claim:${interactionId}`;
  const claim = useRef<string>(undefined);
  const open = interaction.status === "open";
  const { pendingInteractions } = agent;

  useEffect(() => {
    if (!open) {
      writeSessionStorage(claimKey);
      return;
    }
    const stored = readSessionStorage(claimKey);
    if (stored && /^[a-f0-9]{64}$/.test(stored)) claim.current = stored;
    const controller = new AbortController();
    active.current = controller;
    let expiration: ReturnType<typeof setTimeout> | undefined;
    const expire = () => {
      controller.abort();
      writeSessionStorage(claimKey);
      setError(undefined);
      setBlocked("expired");
    };
    void pendingInteractions(controller.signal).then((rows) => {
      if (controller.signal.aborted) return;
      const match = rows.find((row) => row.interactionId === interactionId);
      if (!match) {
        setBlocked("closed");
        return;
      }
      if (match.expiresAt !== undefined) {
        const remaining = match.expiresAt - Date.now();
        if (remaining <= 0) return expire();
        expiration = setTimeout(expire, remaining);
      }
      setPending(match);
      if (match.claimed && !claim.current) setBlocked("claimed");
    }).catch((cause: unknown) => {
      if (!controller.signal.aborted) setError(cause instanceof Error ? cause.message : "The client tool could not be loaded.");
    });
    return () => {
      controller.abort();
      clearTimeout(expiration);
    };
  }, [claimKey, interactionId, open, pendingInteractions]);

  const submit = async (mode: "output" | "error") => {
    const signal = active.current?.signal;
    if (!open || !pending || blocked !== undefined || submission !== undefined || signal === undefined || signal.aborted) return;
    let result: ClientToolResult;
    try {
      result = mode === "output" ? { output: JSON.parse(entry) } : { error: entry.trim() };
    } catch {
      setError("Enter valid JSON to submit a result.");
      return;
    }
    setError(undefined);
    setSubmission("sending");
    let claimed = false;
    try {
      const secret = claim.current ??= createToolClaim();
      writeSessionStorage(claimKey, secret);
      await agent.claimTool(interactionId, secret, signal);
      signal.throwIfAborted();
      claimed = true;
      await agent.submitToolResult(interactionId, secret, result, signal);
      if (!signal.aborted) setSubmission("sent");
    } catch (cause) {
      if (signal.aborted) return;
      const code = cause instanceof Error && "code" in cause ? cause.code : undefined;
      if ((!claimed && code === "interaction_conflict") || code === "stale_interaction") {
        claim.current = undefined;
        writeSessionStorage(claimKey);
        setBlocked(
          code === "interaction_conflict" ? "claimed"
            : pending.expiresAt !== undefined && Date.now() >= pending.expiresAt ? "expired" : "closed"
        );
      } else {
        setError(cause instanceof Error ? cause.message : "The client tool result could not be sent.");
      }
      setSubmission(undefined);
    }
  };

  return <ClientToolCardContent interaction={interaction} pending={pending} entry={entry} onChange={setEntry}
    onSubmit={(mode) => void submit(mode)} submission={submission} error={error} blocked={blocked} />;
}
