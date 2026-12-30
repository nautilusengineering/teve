import readline from "node:readline";
import { stripVTControlCharacters, styleText } from "node:util";
import { answerQuestion, cancelTurn, clearSession, endSession, sendMessage, } from "./client.js";
import { signInEndedText } from "./vendor/eve/channel/sign-in.js";
import { displayProperName } from "./vendor/eve/protocol/session-projection/display-name.js";
const dim = (text) => styleText("dim", text);
const red = (text) => styleText("red", text);
const preview = (value) => {
    const text = (typeof value === "string" ? value : (JSON.stringify(value) ?? "")).replace(/\s+/g, " ");
    return text.length > 160 ? `${text.slice(0, 160)}…` : text;
};
// What a terminal shows two columns wide: emoji, and East Asian wide and fullwidth characters such as ideographs, kana
// and Hangul.
const WIDE = /\p{RGI_Emoji}|[\u1100-\u115f\u2329\u232a\u2e80-\u303e\u3041-\u3247\u3250-\u4dbf\u4e00-\ua4cf\ua960-\ua97f\uac00-\ud7a3\uf900-\ufaff\ufe10-\ufe19\ufe30-\ufe6f\uff00-\uff60\uffe0-\uffe6\u{16fe0}-\u{1b2ff}\u{1f200}-\u{1f265}\u{20000}-\u{3fffd}]/v;
const graphemes = new Intl.Segmenter();
/**
 * What to write to take a step's text off a terminal `width` columns wide. `shown` is the output since that text began
 * at the start of a line, and `lines` are the lines among it that are not the step's text, which are printed again.
 */
export function eraseStep(shown, lines, width) {
    let rows = 0;
    for (const row of shown.split("\n")) {
        rows += 1;
        let column = 0;
        for (const { segment } of graphemes.segment(stripVTControlCharacters(row))) {
            const cells = WIDE.test(segment) ? 2 : 1;
            // A wide character that does not fit at the end of a row starts the next one.
            if (column + cells > width) {
                rows += 1;
                column = 0;
            }
            column += cells;
        }
    }
    return `${rows > 1 ? `\x1b[${rows - 1}A` : ""}\r\x1b[J${lines.map((line) => `${line}\n`).join("")}`;
}
export function createChat(client, options) {
    const rl = readline.createInterface({ input: process.stdin, output: process.stdout, prompt: "› " });
    const waiting = [];
    let busy = false;
    let midLine = false;
    // The output since the text of the turn's current step began, and the lines among it that are not that text.
    let step;
    const write = (text) => {
        process.stdout.write(text);
        midLine = !text.endsWith("\n");
        if (step !== undefined)
            step.shown += text;
    };
    const line = (text) => {
        step?.lines.push(text);
        write(`${midLine ? "\n" : ""}${text}\n`);
    };
    // Takes the step's text off the terminal, or notes the restart when the output is not a terminal.
    const erase = () => {
        const erased = step;
        step = undefined;
        if (erased === undefined)
            return;
        if (!process.stdout.isTTY)
            return line(dim("(the model started over)"));
        process.stdout.write(eraseStep(erased.shown, erased.lines, process.stdout.columns || 80));
        midLine = false;
    };
    const notify = (text) => {
        if (busy) {
            waiting.push(text);
            return;
        }
        if (process.stdout.isTTY) {
            readline.cursorTo(process.stdout, 0);
            readline.clearLine(process.stdout, 0);
        }
        console.log(dim(text));
        rl.prompt(true);
    };
    let question;
    const chosen = (asked, text) => (/^\d+$/.test(text) ? asked.question.options?.[Number(text) - 1]?.label : undefined) ?? text;
    const play = async (outputs) => {
        let streamed = false;
        step = undefined;
        for await (const output of outputs) {
            switch (output.type) {
                case "text.delta":
                    streamed = true;
                    step ??= { shown: "", lines: [] };
                    write(output.text);
                    break;
                case "text.reset":
                    erase();
                    break;
                case "tool.call":
                    line(dim(`⚙ ${output.tool} ${preview(output.input)}`));
                    break;
                case "tool.result":
                    step = undefined;
                    line(dim(`  ↳ ${preview(output.output)}`));
                    break;
                case "tool.error":
                    step = undefined;
                    line(red(`  ✗ ${output.message}`));
                    break;
                case "call.settled":
                    if ("taskId" in output) {
                        if (output.outcome === "failed")
                            line(red(`  ✗ ${output.error}`));
                        break;
                    }
                    if (output.error)
                        line(red(`  ✗ ${output.error.message}`));
                    if (output.error?.code === "APPROVAL_UNAVAILABLE")
                        line(dim("Use the browser chat for tool approvals."));
                    if (output.error?.code === "CLIENT_TOOL_UNAVAILABLE")
                        line(dim("Use the browser chat to complete client tools."));
                    break;
                case "turn.paused":
                    line(dim("The turn is waiting for input."));
                    break;
                case "turn.end":
                    if (!streamed && output.text)
                        write(output.text);
                    if (!streamed && !output.text)
                        line(dim("(no reply)"));
                    break;
                case "turn.error":
                    line(red(`Error: ${output.message}`));
                    break;
                case "turn.cancelled":
                    line(dim("(cancelled)"));
                    break;
                case "context.started":
                    if (output.kind === "compaction")
                        line(dim("(summarizing the conversation to fit the model's context window)"));
                    break;
                case "signin.asked": {
                    line(`Connect ${output.displayName ?? output.name} to continue.`);
                    if (output.instructions)
                        line(dim(`  ${output.instructions}`));
                    if (output.url)
                        line(`  ${output.url}`);
                    if (output.userCode)
                        line(`  Code: ${output.userCode}`);
                    break;
                }
                case "signin.settled":
                    line(dim(signInEndedText({ displayName: displayProperName(output.name), ...output })));
                    break;
                case "question.asked": {
                    question = output;
                    const choices = output.question.options ?? [];
                    line(`? ${output.question.prompt}`);
                    choices.forEach((option, index) => line(dim(`  ${index + 1}. ${option.label}${option.description ? `: ${option.description}` : ""}`)));
                    line(dim(choices.length > 0 ? "Type a number, or an answer of your own." : "Type your answer."));
                    break;
                }
            }
        }
        if (midLine)
            write("\n");
    };
    const turn = async (text) => {
        const asked = question;
        question = undefined;
        await play(asked
            ? answerQuestion(client, { ...options, callId: asked.interactionId ?? asked.callId, answer: chosen(asked, text) })
            : sendMessage(client, { ...options, text }));
    };
    const run = async () => {
        console.log(dim(`Chatting with ${options.agent}, session "${options.session}". /new starts over, /clear empties the conversation, /exit quits, Ctrl+C stops a turn.\n`));
        // Piped input closes the interface at end of file, while a turn may still be running.
        let open = true;
        rl.on("close", () => {
            open = false;
        });
        let stopping = false;
        rl.on("SIGINT", () => {
            if (!busy || stopping)
                return rl.close();
            stopping = true;
            cancelTurn(client, options).then((result) => {
                if (result.status !== "accepted")
                    stopping = false;
            }, (error) => {
                stopping = false;
                line(red(error instanceof Error ? error.message : String(error)));
            });
        });
        rl.prompt();
        for await (const input of rl) {
            const text = input.trim();
            if (text === "/exit")
                break;
            busy = true;
            if (text === "/new") {
                question = undefined;
                await endSession(client, options);
                console.log(dim("Started a new conversation."));
            }
            else if (text === "/clear") {
                question = undefined;
                await clearSession(client, options).then(() => console.log(dim("Cleared the conversation. The session continues.")), (error) => line(red(error instanceof Error ? error.message : String(error))));
            }
            else if (text !== "") {
                await turn(text).catch((error) => line(red(error instanceof Error ? error.message : String(error))));
            }
            busy = false;
            stopping = false;
            waiting.splice(0).forEach((notice) => console.log(dim(notice)));
            console.log();
            if (open)
                rl.prompt();
        }
        rl.close();
    };
    return { run, notify };
}
