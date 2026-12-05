import { cn } from "cn";
import { CornerDownLeftIcon, SquareIcon } from "lucide-react";
import type { ComponentProps, FormEvent, KeyboardEvent } from "react";
import { useState } from "react";
import { Button } from "@/components/ui/button";
import { Textarea } from "@/components/ui/textarea";

export interface PromptInputMessage {
  text: string;
}

export type PromptInputProps = Omit<ComponentProps<"form">, "onSubmit"> & {
  onSubmit: (message: PromptInputMessage) => void;
};

export function PromptInput({ className, onSubmit, children, ...props }: PromptInputProps) {
  const handleSubmit = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    const form = event.currentTarget;
    const textarea = form.elements.namedItem("message");
    const text = textarea instanceof HTMLTextAreaElement ? textarea.value : "";
    onSubmit({ text });
    if (text.trim() !== "") form.reset();
  };

  return (
    <form
      className={cn("flex w-full flex-col rounded-lg border border-input bg-background shadow-xs", className)}
      onSubmit={handleSubmit}
      {...props}
    >
      {children}
    </form>
  );
}

export const PromptInputBody = ({ className, ...props }: ComponentProps<"div">) => (
  <div className={cn("flex flex-col", className)} {...props} />
);

export function PromptInputTextarea({ className, onKeyDown, ...props }: ComponentProps<"textarea">) {
  const [composing, setComposing] = useState(false);

  const handleKeyDown = (event: KeyboardEvent<HTMLTextAreaElement>) => {
    onKeyDown?.(event);
    if (event.defaultPrevented || event.key !== "Enter") return;
    if (composing || event.nativeEvent.isComposing || event.shiftKey) return;
    event.preventDefault();
    event.currentTarget.form?.requestSubmit();
  };

  return (
    <Textarea
      className={cn("max-h-48 min-h-16 resize-none border-0 bg-transparent shadow-none focus-visible:ring-0", className)}
      name="message"
      onCompositionEnd={() => setComposing(false)}
      onCompositionStart={() => setComposing(true)}
      onKeyDown={handleKeyDown}
      {...props}
    />
  );
}

export const PromptInputFooter = ({ className, ...props }: ComponentProps<"div">) => (
  <div className={cn("flex items-center justify-between gap-2 px-3 pb-2.5", className)} {...props} />
);

export type PromptInputSubmitProps = ComponentProps<typeof Button> & {
  status?: "ready" | "streaming";
  onStop?: () => void;
};

export function PromptInputSubmit({ status = "ready", onStop, className, ...props }: PromptInputSubmitProps) {
  const streaming = status === "streaming";
  return (
    <Button
      aria-label={streaming ? "Stop" : "Submit"}
      className={cn(className)}
      onClick={streaming ? onStop : undefined}
      size="icon-sm"
      type={streaming ? "button" : "submit"}
      variant="default"
      {...props}
    >
      {streaming ? <SquareIcon className="size-3.5" /> : <CornerDownLeftIcon className="size-4" />}
    </Button>
  );
}
