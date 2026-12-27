import { spawn } from "node:child_process";
import { z } from "zod";
import { Tool } from "@nodetool-ai/agents";
import type { JsonSchema, ProcessingContext } from "@nodetool-ai/runtime";
import { isString } from "@nodetool-ai/cli-common/predicates";

const MAX_OUTPUT_BYTES = 32_768;
const MAX_TIMEOUT_MS = 120_000;

function createAbortError(signal: AbortSignal): Error {
  const reason: unknown = signal.reason;
  if (reason instanceof Error) {
    if (reason.name === "AbortError") return reason;
    const error = new Error(reason.message || "Command aborted", {
      cause: reason
    });
    error.name = "AbortError";
    return error;
  }
  const error = new Error(
    isString(reason) && reason ? reason : "Command aborted"
  );
  error.name = "AbortError";
  return error;
}

/** Local interactive chat only. Never register this in the shared agent belt. */
export class BashTool extends Tool {
  readonly name = "bash";
  readonly description =
    "Run a bash command on the CLI host in the chat workspace. Commands can " +
    "access the host filesystem and network; this is not a sandbox. " +
    "Use only for commands the user requested. Output is truncated to 32 KiB.";
  protected override readonly jsonSchema: JsonSchema = {
    type: "object",
    properties: {
      command: { type: "string", description: "Bash command to run." },
      timeout_ms: {
        type: "integer",
        description: "Maximum duration in milliseconds (default 30000, maximum 120000)."
      }
    },
    required: ["command"]
  };

  constructor(private readonly cwd: string) {
    super();
  }

  override userMessage(params: Record<string, unknown>): string {
    return `Running bash: ${String(params["command"] ?? "")}`;
  }

  async process(
    context: ProcessingContext,
    params: Record<string, unknown>
  ): Promise<unknown> {
    const { command, timeout_ms = 30_000 } = z.object({
      command: z.string().trim().min(1),
      timeout_ms: z.number().int().min(1).max(MAX_TIMEOUT_MS).optional()
    }).parse(params);
    const abortSignal = context.signal;
    if (abortSignal?.aborted) {
      throw createAbortError(abortSignal);
    }
    return new Promise((resolve, reject) => {
      const child = spawn("bash", ["-lc", command], {
        cwd: this.cwd,
        stdio: ["ignore", "pipe", "pipe"],
        detached: process.platform !== "win32"
      });
      let stdout = "";
      let stderr = "";
      let captured = 0;
      let truncated = false;
      let timedOut = false;
      let aborted = false;
      const append = (target: "stdout" | "stderr", chunk: Buffer): void => {
        const remaining = MAX_OUTPUT_BYTES - captured;
        const part = chunk.subarray(0, Math.max(0, remaining));
        captured += part.length;
        if (part.length < chunk.length) truncated = true;
        if (target === "stdout") stdout += part.toString("utf8");
        else stderr += part.toString("utf8");
      };
      const killChild = (): void => {
        // Kill the process group so a command's descendants cannot outlive timeout or cancellation.
        if (process.platform !== "win32" && child.pid) {
          try {
            process.kill(-child.pid, "SIGKILL");
          } catch {
            child.kill("SIGKILL");
          }
        } else {
          child.kill("SIGKILL");
        }
      };
      child.stdout.on("data", (chunk: Buffer) => append("stdout", chunk));
      child.stderr.on("data", (chunk: Buffer) => append("stderr", chunk));
      const timer = setTimeout(() => {
        timedOut = true;
        killChild();
      }, timeout_ms);
      const onAbort = (): void => {
        aborted = true;
        killChild();
      };
      const cleanup = (): void => {
        clearTimeout(timer);
        abortSignal?.removeEventListener("abort", onAbort);
      };
      abortSignal?.addEventListener("abort", onAbort, { once: true });
      child.once("error", (error) => {
        cleanup();
        reject(
          aborted && abortSignal ? createAbortError(abortSignal) : error
        );
      });
      child.once("close", (exitCode, signal) => {
        cleanup();
        if (aborted && abortSignal) {
          reject(createAbortError(abortSignal));
          return;
        }
        resolve({ stdout, stderr, exit_code: exitCode, signal, timed_out: timedOut, truncated });
      });
    });
  }
}
