/**
 * Lightweight CLI output + prompt helpers.
 *
 * These are pure (only `node:readline`), so command modules can format tables /
 * JSON and prompt the user without pulling in the heavy deploy stack that
 * `deploy-helpers.ts` imports at top level. `deploy-helpers.ts` re-exports
 * everything here for backward compatibility.
 */

import { createInterface } from "node:readline";

/** Print a table to stdout. Missing values render as empty. */
export function printTable<Row extends object>(
  rows: readonly Row[],
  columns?: string[]
): void {
  if (rows.length === 0) {
    console.log("(no results)");
    return;
  }
  // Render every cell up front, keyed by column name. A table prints whatever
  // column names the caller asked for off rows of any object shape, so the
  // lookup is by name — not by a property the row type declares.
  const cells = rows.map(
    (row) =>
      new Map(
        Object.entries(row).map(([column, value]): [string, string] => [
          column,
          String(value ?? "")
        ])
      )
  );
  const cols = columns ?? Object.keys(rows[0]!);
  // Compute widths in a loop rather than Math.max(...spread): a large table
  // would spread thousands of args into one call, risking a max-arguments
  // RangeError and extra allocations.
  const widths = cols.map((c) => {
    let width = c.length;
    for (const rendered of cells) {
      const len = (rendered.get(c) ?? "").length;
      if (len > width) {
        width = len;
      }
    }
    return width;
  });
  const sep = widths.map((w) => "─".repeat(w + 2)).join("┼");
  const header = cols.map((c, i) => ` ${c.padEnd(widths[i]!)} `).join("│");
  console.log(header);
  console.log(sep);
  for (const rendered of cells) {
    console.log(
      cols
        .map((c, i) => ` ${(rendered.get(c) ?? "").padEnd(widths[i]!)} `)
        .join("│")
    );
  }
}

export function asJson(data: unknown): void {
  console.log(JSON.stringify(data, null, 2));
}

export function printKv(rows: Record<string, unknown>): void {
  const list = Object.entries(rows).map(([key, value]) => ({
    key,
    value:
      value !== null && typeof value === "object"
        ? JSON.stringify(value)
        : String(value ?? "")
  }));
  printTable(list, ["key", "value"]);
}

/** Thrown when input ends (Ctrl-D, a closed pipe) before a prompt is answered. */
export class PromptInputEndedError extends Error {
  constructor() {
    super("Input ended before the prompt was answered");
    this.name = "PromptInputEndedError";
  }
}

export interface AskLineOptions {
  input?: NodeJS.ReadableStream;
  output?: NodeJS.WritableStream;
  /** Echo and line editing. Defaults to whether `output` is a terminal. */
  terminal?: boolean;
  /** Called on Ctrl-C. Defaults to exiting with status 130, as `promptHidden` does. */
  onInterrupt?: () => void;
}

/**
 * Ask one question and resolve to the line typed. Without this, a readline
 * question that never gets its line leaves nothing to keep Node running, so
 * Ctrl-C or Ctrl-D at a prompt ended the command silently with status 0.
 * Ctrl-C now exits 130 and the end of input rejects with
 * `PromptInputEndedError`.
 */
export function askLine(
  question: string,
  opts: AskLineOptions = {}
): Promise<string> {
  const output = opts.output ?? process.stderr;
  const rl = createInterface({
    input: opts.input ?? process.stdin,
    output,
    ...(opts.terminal !== undefined && { terminal: opts.terminal })
  });
  return new Promise<string>((resolve, reject) => {
    let answered = false;
    rl.on("SIGINT", () => {
      answered = true;
      rl.close();
      output.write("\n");
      (opts.onInterrupt ?? ((): never => process.exit(130)))();
      reject(new Error("Prompt interrupted"));
    });
    rl.on("close", () => {
      if (!answered) {
        reject(new PromptInputEndedError());
      }
    });
    rl.question(question, (answer) => {
      answered = true;
      rl.close();
      resolve(answer);
    });
  });
}

/** Prompt for a line on stdin (echoes). TTY only — exits if non-TTY. */
export async function promptLine(
  message: string,
  opts?: { default?: string }
): Promise<string> {
  if (!process.stdin.isTTY) {
    console.error(`Missing value for interactive prompt: ${message}`);
    process.exit(1);
  }
  const suffix = opts?.default ? ` [${opts.default}]` : "";
  const answer = (await askLine(`${message}${suffix}: `)).trim();
  return answer || (opts?.default ?? "");
}

/** Prompt for hidden input (typed but not echoed). TTY only. */
export async function promptHidden(message: string): Promise<string> {
  if (!process.stdin.isTTY) {
    console.error(`Missing value for interactive prompt: ${message}`);
    process.exit(1);
  }
  process.stderr.write(message);
  return new Promise<string>((resolve, reject) => {
    let value = "";
    const stdin = process.stdin;
    const wasRaw = stdin.isRaw;
    stdin.setRawMode(true);
    stdin.resume();
    stdin.setEncoding("utf8");

    const onData = (data: string): void => {
      for (const ch of data) {
        if (ch === "\r" || ch === "\n") {
          stdin.setRawMode(wasRaw ?? false);
          stdin.pause();
          stdin.removeListener("data", onData);
          process.stderr.write("\n");
          resolve(value);
          return;
        }
        if (ch === "\x03") {
          stdin.setRawMode(wasRaw ?? false);
          stdin.pause();
          process.exit(130);
        }
        // Ctrl-D on an empty line ends input, as it does at a shell prompt.
        // It is never part of the value.
        if (ch === "\x04") {
          if (value !== "") {
            continue;
          }
          stdin.setRawMode(wasRaw ?? false);
          stdin.pause();
          stdin.removeListener("data", onData);
          process.stderr.write("\n");
          reject(new PromptInputEndedError());
          return;
        }
        // DEL (\x7f, most terminals) or BS (\b) erases the last character.
        if (ch === "\x7f" || ch === "\b") {
          value = value.slice(0, -1);
          continue;
        }
        value += ch;
      }
    };
    stdin.on("data", onData);
  });
}

/**
 * Read a secret value: hidden input on a TTY, else the first line of stdin.
 * Rejects when stdin ends before a line arrives, so `secrets store < /dev/null`
 * fails instead of exiting 0 with nothing stored.
 */
export async function readSecretValue(
  message: string,
  input: NodeJS.ReadableStream & { isTTY?: boolean } = process.stdin
): Promise<string> {
  if (input.isTTY) return promptHidden(message);
  const rl = createInterface({ input, terminal: false });
  try {
    for await (const line of rl) return line;
  } finally {
    rl.close();
  }
  throw new Error("stdin ended before a value was read");
}

/** Yes/no confirm. Non-TTY returns the `force` value (default: false). */
export async function confirm(
  message: string,
  opts?: { force?: boolean; default?: boolean }
): Promise<boolean> {
  if (opts?.force) {
    return true;
  }
  if (!process.stdin.isTTY) {
    return false;
  }
  const defaultYes = opts?.default ?? false;
  const hint = defaultYes ? "[Y/n]" : "[y/N]";
  let answer: string;
  try {
    answer = await promptLine(`${message} ${hint}`);
  } catch (error) {
    // Ctrl-D at a yes/no question declines.
    if (error instanceof PromptInputEndedError) {
      process.stderr.write("\n");
      return false;
    }
    throw error;
  }
  if (!answer) {
    return defaultYes;
  }
  return /^y(es)?$/i.test(answer);
}
