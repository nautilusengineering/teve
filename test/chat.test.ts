import { expect, test } from "vitest";
import { eraseStep } from "../src/chat.js";

// The rows of a terminal `width` columns wide after `output`. It follows text, newlines, a carriage return, the cursor
// going up, and a clear to the end of the screen, and it skips colors. Ideographs and emoji take two columns, and one
// that does not fit at the end of a row starts the next.
function screen(output: string, width: number): string[] {
  const rows: string[][] = [[]];
  let row = 0;
  let column = 0;
  const next = () => {
    row += 1;
    column = 0;
    rows[row] ??= [];
  };
  for (const [, count, code, char] of output.matchAll(/\x1b\[(\d*)([AJm])|([\s\S])/gu)) {
    if (code === "A") row -= Number(count || 1);
    else if (code === "J") rows.splice(row, Infinity, rows[row]!.slice(0, column));
    else if (char === "\r") column = 0;
    else if (char === "\n") next();
    else if (char !== undefined) {
      const cells = char.codePointAt(0)! >= 0x2e80 || /\p{Emoji_Presentation}/u.test(char) ? 2 : 1;
      if (column + cells > width) next();
      rows[row]!.splice(column, cells, char, ...(cells === 2 ? [""] : []));
      column += cells;
    }
  }
  return rows.map((cells) => cells.join(""));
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

test("a restart counts the two columns of each ideograph and emoji in the rows it takes off", () => {
  // Nine columns hold four ideographs and leave the ninth empty, so nine ideographs take three rows.
  const ideographs = "今日の東京は晴れで";
  expect(screen(`› 天気\n${ideographs}`, 9)).toEqual(["› 天気", "今日の東", "京は晴れ", "で"]);
  expect(screen(`› 天気\n${ideographs}${eraseStep(ideographs, [], 9)}`, 9)).toEqual(["› 天気", ""]);

  // Fourteen characters fit in fourteen columns, but six emoji make the line two rows.
  const emoji = "Checks: ✅✅✅✅✅✅";
  expect(screen(`› hi\n${emoji}`, 14)).toEqual(["› hi", "Checks: ✅✅✅", "✅✅✅"]);
  expect(screen(`› hi\n${emoji}${eraseStep(emoji, [], 14)}`, 14)).toEqual(["› hi", ""]);
});
