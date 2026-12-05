import { type ToolModelOutput, type ToolModelOutputContext } from "./model-output.js";
/** Options for {@link offloadContent}. */
export interface OffloadContentOptions<TOutput> {
    /**
     * Largest result, in UTF-8 bytes, that goes to the model as it is. A larger
     * result is written to a sandbox file and the model gets a short note with
     * the file's path. Defaults to 20,000 bytes, about 5,000 tokens.
     */
    readonly maxBytes?: number;
    /**
     * What the model gets when a result is over `maxBytes` and cannot be saved,
     * because it is over 10 MB, there is no sandbox that keeps files after the
     * call, or opening the sandbox, writing the file or measuring the saved
     * results fails. eve logs one warning per session either way.
     *
     * - `"inline"` sends the projected result, so nothing is lost and the context may
     *   grow. This is the default.
     * - `"summary"` sends only its size, shape and first lines, so the context
     *   stays small and the rest of the result is gone.
     */
    readonly fallback?: "inline" | "summary";
    /**
     * Projects the output before its size is checked. Defaults to
     * `ctx.defaultModelOutput`, which is what the model sees without a
     * `toModelOutput`.
     */
    readonly toModelOutput?: (output: TOutput, ctx: ToolModelOutputContext) => ToolModelOutput | Promise<ToolModelOutput>;
}
/**
 * Builds a `toModelOutput` that keeps a large tool result out of the model's
 * context. A result over `maxBytes` is written to a file under
 * `/tmp/.eve/tool-results/` in the session's sandbox, and the model gets the
 * file's path and a one-line description of its shape, so it can read parts
 * of it with `jq`, `head` or `read_file`.
 *
 * The file holds the projected output, the same text or JSON the model would
 * have seen, so a `toModelOutput` that redacts a field also keeps it out of
 * the file. A result over 10 MB is never saved. The sandbox keeps at most
 * 100 saved results and 100 MB of them: when a new result takes it over, the
 * oldest saved results are removed, so the model runs that tool again to get
 * one back. When a result cannot be saved, `fallback` decides what the model
 * gets. Error results and results with
 * file parts are never written.
 *
 * ```ts
 * defineMcpClientConnection({
 *   url,
 *   toolCall: { toModelOutput: offloadContent() },
 * });
 * ```
 */
export declare function offloadContent<TOutput = unknown>(options?: OffloadContentOptions<TOutput>): (output: TOutput, ctx?: ToolModelOutputContext) => Promise<ToolModelOutput>;
