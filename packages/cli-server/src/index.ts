import { Command, InvalidArgumentError } from "commander";
import { spawn } from "node:child_process";
import { fileURLToPath } from "node:url";
import { numericOptionParser } from "@nodetool-ai/cli-common/numeric-options";
import { attachChildSignalForwarders } from "./signals.js";

function parseHostOption(value: string): string {
  const trimmed = value.trim();
  if (trimmed === "" || /\s/.test(trimmed)) {
    throw new InvalidArgumentError(`--host must be a non-empty hostname or IP address (got "${value}")`);
  }
  return trimmed;
}

/** Start the classic HTTP/WebSocket server with the installed pack source. */
export function createProgram(): Command {
  const program = new Command("nodetool");
  program
    .command("serve")
    .description("Start the classic NodeTool HTTP and WebSocket server")
    .option("--host <host>", "Host to bind", parseHostOption, "127.0.0.1")
    .option("--port <port>", "Port to listen on, or 0 for any free port", numericOptionParser("--port", { integer: true, min: 0, max: 65535 }), 7777)
    .action(async (flags: { host: string; port: number }) => {
      const { refusePackInstallsInProcess } = await import("@nodetool-ai/pack-manager/packs/install-process");
      refusePackInstallsInProcess("serve");
      const preload = new URL(import.meta.url.endsWith(".ts") ? "./packs/preload.ts" : "./packs/preload.js", import.meta.url);
      const target = new URL(import.meta.url.endsWith(".ts") ? "./packs/serve.ts" : "./packs/serve.js", import.meta.url);
      const child = spawn(
        process.execPath,
        [...process.execArgv, "--import", preload.href, fileURLToPath(target)],
        { stdio: "inherit", env: { ...process.env, HOST: flags.host, PORT: String(flags.port) } }
      );
      const detachSignals = attachChildSignalForwarders(child);
      try {
        process.exitCode = await new Promise<number>((resolve, reject) => {
          child.once("error", reject);
          child.once("exit", (code, signal) => resolve(code ?? (signal === "SIGINT" ? 130 : signal === "SIGTERM" ? 143 : 1)));
        });
      } finally {
        detachSignals();
      }
    });
  return program;
}
export async function run(argv: readonly string[] = process.argv.slice(2)): Promise<void> { await createProgram().parseAsync([...argv], { from: "user" }); }
export const feature = { descriptor: { id: "cli-server", apiVersion: 1, requires: ["core", "text"], capabilities: ["cli:server"] }, run };
