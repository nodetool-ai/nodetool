import { spawn } from "node:child_process";
import { EventEmitter } from "node:events";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { describe, expect, it, vi } from "vitest";
import { attachChildSignalForwarders, forwardedSignalsForPlatform, type SignalTarget } from "../src/signals.js";

class FakeProcess extends EventEmitter {
  override on(event: NodeJS.Signals, listener: () => void): this {
    return super.on(event, listener);
  }
  override removeListener(event: NodeJS.Signals, listener: () => void): this {
    return super.removeListener(event, listener);
  }
}

describe("child signal forwarding", () => {
  it("forwards repeated SIGINT, SIGTERM, and SIGUSR2 on POSIX without detaching after the first signal", () => {
    expect(forwardedSignalsForPlatform("linux")).toEqual(["SIGINT", "SIGTERM", "SIGUSR2"]);
    const proc = new FakeProcess();
    const kill = vi.fn(() => true);
    const child: SignalTarget = { exitCode: null, signalCode: null, kill };
    const detach = attachChildSignalForwarders(child, proc, "linux");

    proc.emit("SIGUSR2");
    proc.emit("SIGUSR2");
    proc.emit("SIGINT");
    proc.emit("SIGINT");
    proc.emit("SIGTERM");
    proc.emit("SIGTERM");
    proc.emit("SIGBREAK");

    expect(kill.mock.calls).toEqual([
      ["SIGUSR2"],
      ["SIGUSR2"],
      ["SIGINT"],
      ["SIGINT"],
      ["SIGTERM"],
      ["SIGTERM"]
    ]);

    detach();
    expect(proc.listenerCount("SIGINT")).toBe(0);
    expect(proc.listenerCount("SIGTERM")).toBe(0);
    expect(proc.listenerCount("SIGUSR2")).toBe(0);
  });

  it("forwards repeated SIGINT, SIGTERM, and SIGBREAK on Windows", () => {
    expect(forwardedSignalsForPlatform("win32")).toEqual(["SIGINT", "SIGTERM", "SIGBREAK"]);
    const proc = new FakeProcess();
    const kill = vi.fn(() => true);
    const child: SignalTarget = { exitCode: null, signalCode: null, kill };
    const detach = attachChildSignalForwarders(child, proc, "win32");

    proc.emit("SIGBREAK");
    proc.emit("SIGBREAK");
    proc.emit("SIGINT");
    proc.emit("SIGTERM");
    proc.emit("SIGUSR2");

    expect(kill.mock.calls).toEqual([
      ["SIGBREAK"],
      ["SIGBREAK"],
      ["SIGINT"],
      ["SIGTERM"]
    ]);

    detach();
    expect(proc.listenerCount("SIGBREAK")).toBe(0);
  });

  it("does not signal an already-exited child", () => {
    const proc = new FakeProcess();
    const kill = vi.fn(() => true);
    const child: SignalTarget = { exitCode: 0, signalCode: null, kill };
    const detach = attachChildSignalForwarders(child, proc, "linux");
    proc.emit("SIGINT");
    expect(kill).not.toHaveBeenCalled();
    detach();
  });

  it.skipIf(process.platform === "win32")(
    "keeps a real wrapper process alive across SIGUSR2 and repeated SIGINT until the child exits",
    async () => {
      const dir = await mkdtemp(join(tmpdir(), "nodetool-cli-server-signals-"));
      try {
        const signalsModule = pathToFileURL(resolve(import.meta.dirname, "../dist/signals.js")).href;
        const childScript = join(dir, "child.mjs");
        const wrapperScript = join(dir, "wrapper.mjs");

        await writeFile(
          childScript,
          `
            let sigints = 0;
            process.on("SIGUSR2", () => { process.stdout.write("CHILD:SIGUSR2\\n"); });
            process.on("SIGINT", () => {
              sigints += 1;
              process.stdout.write("CHILD:SIGINT:" + sigints + "\\n");
              if (sigints >= 2) { process.exit(0); }
            });
            process.stdout.write("CHILD:READY\\n");
            setInterval(() => {}, 1000);
          `
        );
        await writeFile(
          wrapperScript,
          `
            import { spawn } from "node:child_process";
            import { attachChildSignalForwarders } from ${JSON.stringify(signalsModule)};
            const child = spawn(process.execPath, [${JSON.stringify(childScript)}], { stdio: "inherit" });
            const detach = attachChildSignalForwarders(child);
            try {
              process.exitCode = await new Promise((resolve, reject) => {
                child.once("error", reject);
                child.once("exit", (code) => resolve(code ?? 1));
              });
            } finally {
              detach();
            }
          `
        );

        const wrapper = spawn(process.execPath, [wrapperScript], { stdio: ["ignore", "pipe", "pipe"] });
        let output = "";
        let stderr = "";
        wrapper.stdout.on("data", chunk => { output += chunk.toString(); });
        wrapper.stderr.on("data", chunk => { stderr += chunk.toString(); });
        const exited = new Promise<{ code: number | null; signal: NodeJS.Signals | null }>((resolveExit, reject) => {
          wrapper.once("error", reject);
          wrapper.once("exit", (code, signal) => resolveExit({ code, signal }));
        });

        const waitForText = async (needle: string): Promise<void> => {
          for (let attempt = 0; attempt < 100; attempt++) {
            if (output.includes(needle)) { return; }
            if (wrapper.exitCode !== null) { throw new Error(`Wrapper exited early (${wrapper.exitCode}): ${output} ${stderr}`); }
            await new Promise(resolveWait => setTimeout(resolveWait, 50));
          }
          throw new Error(`Timed out waiting for ${needle}. Output: ${output} ${stderr}`);
        };

        try {
          await waitForText("CHILD:READY");
          wrapper.kill("SIGUSR2");
          await waitForText("CHILD:SIGUSR2");
          wrapper.kill("SIGINT");
          await waitForText("CHILD:SIGINT:1");
          wrapper.kill("SIGINT");
          await waitForText("CHILD:SIGINT:2");
          const result = await exited;
          expect(result, stderr).toEqual({ code: 0, signal: null });
        } finally {
          if (wrapper.exitCode === null && wrapper.signalCode === null) {
            wrapper.kill("SIGKILL");
          }
        }
      } finally {
        await rm(dir, { recursive: true, force: true });
      }
    },
    15000
  );
});
