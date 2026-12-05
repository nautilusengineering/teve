import { cn } from "cn";
import { CheckCircleIcon, ChevronDownIcon, CircleIcon, ClockIcon, WrenchIcon, XCircleIcon } from "lucide-react";
import type { ComponentProps, ReactNode } from "react";
import { isValidElement } from "react";
import { Badge } from "@/components/ui/badge";

export type ToolState =
  | "approval-requested"
  | "approval-responded"
  | "input-available"
  | "input-streaming"
  | "output-available"
  | "output-denied"
  | "output-error";

const CodeBlock = ({ code }: { code: string }) => (
  <pre className="overflow-x-auto p-3 font-mono text-xs">
    <code>{code}</code>
  </pre>
);

export const Tool = ({ className, ...props }: ComponentProps<"details">) => (
  <details className={cn("group not-prose mb-4 w-full rounded-md border", className)} {...props} />
);

const statusLabels: Record<ToolState, string> = {
  "approval-requested": "Awaiting Approval",
  "approval-responded": "Responded",
  "input-available": "Running",
  "input-streaming": "Pending",
  "output-available": "Completed",
  "output-denied": "Denied",
  "output-error": "Error",
};

const statusIcons: Record<ToolState, ReactNode> = {
  "approval-requested": <ClockIcon className="size-4 text-yellow-600" />,
  "approval-responded": <CheckCircleIcon className="size-4 text-blue-600" />,
  "input-available": <ClockIcon className="size-4 animate-pulse" />,
  "input-streaming": <CircleIcon className="size-4" />,
  "output-available": <CheckCircleIcon className="size-4 text-green-600" />,
  "output-denied": <XCircleIcon className="size-4 text-orange-600" />,
  "output-error": <XCircleIcon className="size-4 text-red-600" />,
};

export type ToolHeaderProps = ComponentProps<"summary"> & {
  title?: string;
  toolName: string;
  state: ToolState;
};

export const ToolHeader = ({ className, title, state, toolName, ...props }: ToolHeaderProps) => (
  <summary
    className={cn(
      "flex w-full cursor-pointer list-none items-center justify-between gap-4 p-3 [&::-webkit-details-marker]:hidden",
      className,
    )}
    {...props}
  >
    <div className="flex items-center gap-2">
      <WrenchIcon className="size-4 text-muted-foreground" />
      <span className="font-medium text-sm">{title ?? toolName}</span>
      <Badge className="gap-1.5 rounded-full text-xs" variant="secondary">
        {statusIcons[state]}
        {statusLabels[state]}
      </Badge>
    </div>
    <ChevronDownIcon className="size-4 text-muted-foreground transition-transform group-open:rotate-180" />
  </summary>
);

export const ToolContent = ({ className, ...props }: ComponentProps<"div">) => (
  <div className={cn("space-y-4 p-4 text-popover-foreground outline-none", className)} {...props} />
);

export const ToolInput = ({ className, input, ...props }: ComponentProps<"div"> & { input: unknown }) => (
  <div className={cn("space-y-2 overflow-hidden", className)} {...props}>
    <h4 className="font-medium text-muted-foreground text-xs uppercase tracking-wide">Parameters</h4>
    <div className="rounded-md bg-muted/50">
      <CodeBlock code={JSON.stringify(input, null, 2)} />
    </div>
  </div>
);

export const ToolOutput = ({
  className,
  output,
  errorText,
  ...props
}: ComponentProps<"div"> & { output?: unknown; errorText?: string }) => {
  if (!(output || errorText)) return null;

  let rendered: ReactNode = <div>{output as ReactNode}</div>;
  if (typeof output === "object" && !isValidElement(output)) {
    rendered = <CodeBlock code={JSON.stringify(output, null, 2)} />;
  } else if (typeof output === "string") {
    rendered = <CodeBlock code={output} />;
  }

  return (
    <div className={cn("space-y-2", className)} {...props}>
      <h4 className="font-medium text-muted-foreground text-xs uppercase tracking-wide">
        {errorText ? "Error" : "Result"}
      </h4>
      <div
        className={cn(
          "overflow-x-auto rounded-md text-xs [&_table]:w-full",
          errorText ? "bg-destructive/10 text-destructive" : "bg-muted/50 text-foreground",
        )}
      >
        {errorText && <div className="p-3">{errorText}</div>}
        {rendered}
      </div>
    </div>
  );
};
