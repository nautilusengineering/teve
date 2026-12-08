import { expect, test } from "vitest";
import { eraseStep } from "../src/chat.js";

// The rows of a terminal `width` columns wide after `output`. It follows text, newlines, a carriage return, the cursor
// going up, and a clear to the end of the screen, and it skips colors.
function screen(output: string, width: number): string[] {
  const rows = [""];
  let row = 0;
  let column = 0;
  for (const [, count, code, char] of output.matchAll(/\x1b\[(\d*)([AJm])|([\s\S])/g)) {
    if (code === "A") row -= Number(count || 1);
    else if (code === "J") rows.splice(row, Infinity, rows[row]!.slice(0, column));
    else if (char === "\r") column = 0;
    else if (char === "\n") {
      row += 1;
      column = 0;
      rows[row] ??= "";
    } else if (char !== undefined) {
      if (column === width) {
        row += 1;
        column = 0;
        rows[row] ??= "";
      }
      rows[row] = rows[row]!.slice(0, column) + char + rows[row]!.slice(column + 1);
      column += 1;
    }
  }
  return rows;
}

test("a restart takes the step's text off the terminal and keeps a status line printed among it", () => {
  const status = "\x1b[2m(compacting)\x1b[22m";
  // The step's text, then a status line, which starts on a new line because the text ended in the middle of one.
  const shown = `Let me think.\nIt is 21 degrees in Paris today.\n${status}\n`;
  const before = `› weather in Paris\n${shown}`;
  expect(screen(before, 20)).toEqual([
    "› weather in Paris",
    "Let me think.",
    "It is 21 degrees in ",
    "Paris today.",
    "(compacting)",
    "",
  ]);

  expect(screen(before + eraseStep(shown, [status], 20), 20)).toEqual(["› weather in Paris", "(compacting)", ""]);
});

test("a restart takes text that still ends in the middle of a line off the terminal", () => {
  const before = "› hi\nYou said: ";
  expect(screen(before + eraseStep("You said: ", [], 80), 80)).toEqual(["› hi", ""]);
});
