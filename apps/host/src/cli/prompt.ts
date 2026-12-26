/** Questions to the user at the terminal, or to the lines of a pipe. */
import { createInterface, type Interface } from "node:readline";
import { Writable } from "node:stream";

export interface Prompt {
  /** Someone is typing, and can answer a question again. */
  readonly isTerminal: boolean;
  /** Undefined when there is no more input, or the user pressed Ctrl+C. A hidden answer is never shown (C-21). */
  ask(question: string, isHidden?: boolean): Promise<string | undefined>;
  close(): void;
}

export interface PromptStreams {
  input: NodeJS.ReadableStream & { isTTY?: boolean };
  output: { write(text: string): unknown };
}

export function openPrompt({ input, output }: PromptStreams): Prompt {
  const isTerminal = input.isTTY === true;
  let isSilent = true;
  // In a terminal readline writes what the user types. Only here it can be held back.
  const echo = new Writable({
    write(chunk, _encoding, done) {
      if (!isSilent) output.write(String(chunk));
      done();
    },
  });
  let lines: Interface | undefined;
  const early: string[] = [];
  let isOver = false;
  let answer: ((line: string | undefined) => void) | undefined;
  const settle = (line: string | undefined) => {
    const waiting = answer;
    answer = undefined;
    waiting?.(line);
  };
  /** A new line editor. The one before is dropped with all it holds: its text and what was cut from it. */
  function open(): void {
    const old = lines;
    lines = undefined;
    old?.close();
    const editor = createInterface({ input, output: echo, terminal: isTerminal, historySize: 0 });
    lines = editor;
    editor.on("line", (line) => {
      if (answer) settle(line);
      // What is typed ahead in a terminal could be a key that the next question would show.
      else if (!isTerminal) early.push(line);
    });
    editor.on("SIGINT", () => editor.close());
    editor.on("close", () => {
      if (lines !== editor) return;
      isOver = true;
      settle(undefined);
    });
  }
  open();

  return {
    isTerminal,
    async ask(question, isHidden = false) {
      if (isTerminal && !isOver) {
        // A key could still stand in the editor, and a keypress at this question would show it (C-21).
        // Before the question is written: while the editors change, the terminal itself echoes what is typed.
        open();
        // The editor writes the question again when it draws the line anew, such as after Backspace.
        lines?.setPrompt(`${question} `);
      }
      output.write(`${question} `);
      const next = early.shift();
      if (next !== undefined || isOver) {
        output.write("\n");
        return next;
      }
      isSilent = isHidden || !isTerminal;
      const line = await new Promise<string | undefined>((resolve) => {
        answer = resolve;
      });
      // The end of a line that was shown is shown too.
      if (isSilent || line === undefined) output.write("\n");
      isSilent = true;
      return line;
    },
    close: () => lines?.close(),
  };
}
