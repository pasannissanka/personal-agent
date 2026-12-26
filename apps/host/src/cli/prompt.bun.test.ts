// The questions of hn setup, on a pipe and on a terminal.
import { describe, expect, test } from "bun:test";
import { PassThrough } from "node:stream";
import { openPrompt } from "./prompt";

function open(isTTY = false) {
  const stream = new PassThrough();
  const input = isTTY ? Object.assign(stream, { isTTY, setRawMode: () => stream }) : stream;
  let written = "";
  const output = {
    write(text: string) {
      written += text;
    },
  };
  return { input, prompt: openPrompt({ input, output }), written: () => written };
}

describe("a prompt without a terminal", () => {
  test.each([
    ["in one chunk", ["one\ntwo\n\nfour\n"]],
    ["byte by byte", [..."one\ntwo\n\nfour\n"]],
    ["split inside lines", ["on", "e\ntw", "o\n\nfo", "ur\n"]],
  ])("takes one line for each answer, %s", async (_, chunks) => {
    const { input, prompt } = open();
    for (const chunk of chunks) input.write(chunk);
    input.end();
    const answers: (string | undefined)[] = [];
    for (let i = 0; i < 6; i++) answers.push(await prompt.ask("next: "));
    prompt.close();
    expect(answers).toEqual(["one", "two", "", "four", undefined, undefined]);
  });

  test("waits for a line that comes later, and for the end", async () => {
    const { input, prompt } = open();
    const first = prompt.ask("next: ");
    setImmediate(() => input.write("late\n"));
    expect(await first).toBe("late");
    const second = prompt.ask("next: ");
    setImmediate(() => input.end());
    expect(await second).toBeUndefined();
    prompt.close();
  });

  test("C-21 writes the questions, and never a hidden answer", async () => {
    const { input, prompt, written } = open();
    input.end("zqzqzq\n");
    expect(await prompt.ask("Key: ", true)).toBe("zqzqzq");
    prompt.close();
    expect(written()).toContain("Key: ");
    expect(written()).not.toContain("zq");
  });
});

describe("a prompt on a terminal", () => {
  test.each([
    ["echoes a normal answer", false],
    ["C-21 does not echo a hidden answer", true],
  ])("%s", async (_, isHidden) => {
    const { input, prompt, written } = open(true);
    const answer = prompt.ask("Name: ", isHidden);
    for (const key of "zqzqzq\r") input.write(key);
    expect(await answer).toBe("zqzqzq");
    prompt.close();
    expect(written()).toContain("Name: ");
    expect(written().includes("z")).toBe(!isHidden);
    expect(written().includes("q")).toBe(!isHidden);
  });

  test.each([
    ["the rest of a paste with a line break", "zqz\rqzq", "\x7f"],
    ["a line that was cut", "zqzqzq\x15other\r", "\x19"],
  ])("C-21 %s does not come back at the next question", async (_, typed, next) => {
    const { input, prompt, written } = open(true);
    const hidden = prompt.ask("Key: ", true);
    input.write(typed);
    await hidden;
    const shown = prompt.ask("Name: ");
    input.write(`${next}ok\r`);
    expect(await shown).toBe("ok");
    prompt.close();
    expect(written()).not.toMatch(/[zq]/);
  });

  test("C-21 the terminal does not echo from the question to its answer", async () => {
    const steps: string[] = [];
    const stream = new PassThrough();
    const setRawMode = (isRaw: boolean) => void steps.push(isRaw ? "raw" : "echoes");
    const prompt = openPrompt({
      input: Object.assign(stream, { isTTY: true, setRawMode }),
      output: { write: (text) => void steps.push(text) },
    });
    for (const question of ["Name:", "Key:"]) {
      steps.length = 0;
      const answer = prompt.ask(question, true);
      stream.write("zq\r");
      await answer;
      const asked = steps.indexOf(`${question} `);
      expect(steps.slice(0, asked).at(-1)).toBe("raw");
      expect(steps.slice(asked)).not.toContain("echoes");
    }
    prompt.close();
  });

  test.each([false, true])("Ctrl+C gives undefined (hidden: %p)", async (isHidden) => {
    const { input, prompt } = open(true);
    const answer = prompt.ask("Name: ", isHidden);
    input.write("zq\x03");
    expect(await answer).toBeUndefined();
    prompt.close();
  });
});
