import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import net from "node:net";
import { tmpdir } from "node:os";
import path from "node:path";
import { PassThrough } from "node:stream";
import { Command } from "commander";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  ExtensionWsHub,
  NativeHost,
  registerExtensionHub
} from "@nodetool-ai/browser";
import { registerExtensionCommands } from "../src/commands/extension.js";

function encodeNativeMessage(message: unknown): Buffer {
  const payload = Buffer.from(JSON.stringify(message), "utf8");
  const header = Buffer.alloc(4);
  header.writeUInt32LE(payload.length, 0);
  return Buffer.concat([header, payload]);
}

const wait = (ms: number): Promise<void> =>
  new Promise((resolve) => setTimeout(resolve, ms));

describe("nodetool extension status", () => {
  let tmpDir: string;
  let distDir: string;
  let socketPath: string;
  let originalSocketEnv: string | undefined;
  let originalDistEnv: string | undefined;
  let originalExitCode: string | number | null | undefined;
  let host: NativeHost | null = null;
  let toHost: PassThrough;
  let fromHost: PassThrough;

  const runStatus = async (): Promise<string[]> => {
    const lines: string[] = [];
    const spy = vi.spyOn(console, "log").mockImplementation((...args: unknown[]) => {
      lines.push(args.map((arg) => String(arg)).join(" "));
    });
    try {
      const program = new Command();
      registerExtensionCommands(program);
      await program.parseAsync(["node", "nodetool", "extension", "status"]);
    } finally {
      spy.mockRestore();
    }
    return lines;
  };

  beforeEach(async () => {
    originalSocketEnv = process.env.NODETOOL_BROWSER_BRIDGE_SOCKET;
    originalDistEnv = process.env.NODETOOL_EXTENSION_DIST;
    originalExitCode = process.exitCode;
    process.exitCode = undefined;

    tmpDir = mkdtempSync(path.join(tmpdir(), "nt-cli-ext-"));
    distDir = path.join(tmpDir, "dist");
    socketPath = path.join(tmpDir, "host.sock");
    writeFileSync(
      path.join(tmpDir, "manifest.json"),
      JSON.stringify({ name: "Nodetool", version: "2.2.0" }),
      "utf8"
    );
    process.env.NODETOOL_EXTENSION_DIST = tmpDir;
    process.env.NODETOOL_BROWSER_BRIDGE_SOCKET = socketPath;

    toHost = new PassThrough();
    fromHost = new PassThrough();
    host = new NativeHost({ input: toHost, output: fromHost, socketPath });
    await host.start();
  });

  afterEach(async () => {
    registerExtensionHub(null);
    if (host) {
      await host.close();
      host = null;
    }
    if (originalSocketEnv === undefined) {
      delete process.env.NODETOOL_BROWSER_BRIDGE_SOCKET;
    } else {
      process.env.NODETOOL_BROWSER_BRIDGE_SOCKET = originalSocketEnv;
    }
    if (originalDistEnv === undefined) {
      delete process.env.NODETOOL_EXTENSION_DIST;
    } else {
      process.env.NODETOOL_EXTENSION_DIST = originalDistEnv;
    }
    process.exitCode = originalExitCode;
    rmSync(tmpDir, { recursive: true, force: true });
    vi.restoreAllMocks();
  });

  it("prints matching versions with no mismatch warning when up to date", async () => {
    toHost.write(encodeNativeMessage({ kind: "hello", version: "2.2.0" }));
    await wait(50);

    const output = await runStatus();
    expect(output).toContain("connected");
    expect(output).toContain("transport: native");
    expect(output).toContain("connectedVersion: 2.2.0");
    expect(output).toContain("bundledVersion: 2.2.0");
    expect(output.some((line) => line.startsWith("warning:"))).toBe(false);
    expect(process.exitCode).toBeUndefined();
  });

  it("reports transport: websocket when connected through the in-process ExtensionWsHub", async () => {
    const hub = new ExtensionWsHub();
    registerExtensionHub(hub);
    const fakeSocket = {
      readyState: 1,
      send: () => undefined,
      close: () => undefined
    };
    hub.attachExtension(fakeSocket);
    hub.handleExtensionMessage(
      fakeSocket,
      JSON.stringify({ kind: "hello", version: "2.2.0", protocolVersion: 2 })
    );

    const output = await runStatus();
    expect(output).toContain("connected");
    expect(output).toContain("transport: websocket");
    expect(output).toContain("connectedVersion: 2.2.0");
    expect(output.some((line) => line.startsWith("warning:"))).toBe(false);
    hub.close();
  });

  it("reports legacy, outdated, and ahead extension mismatches with clear instructions", async () => {
    const legacyOutput = await runStatus();
    expect(legacyOutput).toContain("connectedVersion: none");
    expect(
      legacyOutput.some((line) =>
        line.includes("extension version mismatch (legacy:")
      )
    ).toBe(true);

    toHost.write(encodeNativeMessage({ kind: "hello", version: "2.1.0" }));
    await wait(50);
    const outdatedOutput = await runStatus();
    expect(outdatedOutput).toContain("connectedVersion: 2.1.0");
    expect(
      outdatedOutput.some((line) =>
        line.includes("extension version mismatch (outdated: connected v2.1.0, bundled v2.2.0)")
      )
    ).toBe(true);

    toHost.write(encodeNativeMessage({ kind: "hello", version: "2.3.0" }));
    await wait(50);
    const aheadOutput = await runStatus();
    expect(aheadOutput).toContain("connectedVersion: 2.3.0");
    expect(
      aheadOutput.some((line) =>
        line.includes("extension version mismatch (ahead: connected v2.3.0, bundled v2.2.0)")
      )
    ).toBe(true);
  });

  it("reports host_outdated when connected to a legacy native host process", async () => {
    await host!.close();
    host = null;
    const legacySocket = path.join(tmpDir, "legacy.sock");
    process.env.NODETOOL_BROWSER_BRIDGE_SOCKET = legacySocket;

    const legacyServer = net.createServer((socket) => {
      let buf = "";
      socket.setEncoding("utf8");
      socket.on("data", (chunk: string) => {
        buf += chunk;
        for (let nl = buf.indexOf("\n"); nl >= 0; nl = buf.indexOf("\n")) {
          const line = buf.slice(0, nl);
          buf = buf.slice(nl + 1);
          const msg = JSON.parse(line) as { kind?: string; ts?: number };
          if (msg.kind === "ping") {
            socket.write(`${JSON.stringify({ kind: "pong", ts: msg.ts })}\n`);
          }
        }
      });
    });
    await new Promise<void>((resolve) => legacyServer.listen(legacySocket, () => resolve()));
    try {
      const output = await runStatus();
      expect(output).toContain("connected");
      expect(
        output.some((line) =>
          line.includes("extension version mismatch (host_outdated:") &&
          line.includes("nodetool extension install")
        )
      ).toBe(true);
    } finally {
      await new Promise<void>((resolve) => legacyServer.close(() => resolve()));
    }
  });

  it("sets exitCode=1 when disconnected and suppresses mismatch warnings", async () => {
    await host!.close();
    host = null;
    process.env.NODETOOL_BROWSER_BRIDGE_SOCKET = path.join(distDir, "missing.sock");

    const output = await runStatus();
    expect(output).toContain("not connected");
    expect(output).toContain("transport: none");
    expect(output.some((line) => line.startsWith("warning:"))).toBe(false);
    expect(process.exitCode).toBe(1);
  });
});
