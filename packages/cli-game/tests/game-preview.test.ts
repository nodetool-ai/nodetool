import { chmod, mkdir, mkdtemp, rename, rm, writeFile } from "node:fs/promises";
import { createConnection } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Writable } from "node:stream";
import type { IncomingMessage, ServerResponse } from "node:http";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { isLoopbackHost } from "@nodetool-ai/cli-common/preview-access";
import { createGamePreviewHandler, GamePreviewBuilder, startGamePreviewServer, type GamePreviewDeps } from "../src/commands/game-preview.js";

let dir: string;
beforeEach(async () => { dir = await mkdtemp(join(tmpdir(), "game-preview-test-")); });
afterEach(async () => { await rm(dir, { recursive: true, force: true }); });

/** Valid when the file holds {"valid": true}; the build writes the document's title into index.html. */
function fakeDeps(builds: string[]): GamePreviewDeps<{ title: string }> {
  return {
    load: async (path) => {
      const { readFile } = await import("node:fs/promises");
      const value = JSON.parse(await readFile(path, "utf8")) as { valid: boolean; title: string };
      return value.valid ? { document: { title: value.title }, errors: [] } : { document: null, errors: ["scenes: Too small"] };
    },
    build: async (document, outputDir) => {
      builds.push(outputDir);
      await mkdir(join(outputDir, "assets"), { recursive: true });
      await writeFile(join(outputDir, "index.html"), `<title>${document.title}</title>`);
      await writeFile(join(outputDir, "player.wasm"), Buffer.from([0, 97, 115, 109]));
    }
  };
}

describe("game preview builder", () => {
  it("rebuilds only when the file changes, and keeps the last good build on an invalid change", async () => {
    const file = join(dir, "game.json");
    const work = join(dir, "work");
    await mkdir(work);
    const builds: string[] = [];
    const builder = new GamePreviewBuilder(file, work, fakeDeps(builds), undefined);

    await writeFile(file, JSON.stringify({ valid: true, title: "one" }));
    await builder.check();
    await builder.check();
    expect(builder.status).toMatchObject({ build: 1, state: "ready", errors: [] });
    expect(builds).toHaveLength(1);

    await writeFile(file, JSON.stringify({ valid: false, title: "two" }));
    await builder.check();
    expect(builder.status).toMatchObject({ build: 1, state: "invalid", errors: ["scenes: Too small"] });
    expect(builder.directory(1)).not.toBeNull();

    await writeFile(file, JSON.stringify({ valid: true, title: "three" }));
    await builder.check();
    await writeFile(file, JSON.stringify({ valid: true, title: "four" }));
    await builder.check();
    expect(builder.status).toMatchObject({ build: 3, state: "ready" });
    expect(builder.directory(1)).toBeNull();
    expect(builder.directory(2)).not.toBeNull();
  });

  it("reports a failed build without its error text", async () => {
    const file = join(dir, "game.json");
    await writeFile(file, JSON.stringify({ valid: true, title: "x" }));
    const lines: string[] = [];
    const builder = new GamePreviewBuilder(file, dir, {
      load: async () => ({ document: {}, errors: [] }),
      build: async () => { throw new Error("/secret/path exploded"); }
    }, undefined, (line) => lines.push(line));
    await builder.check();
    expect(builder.status.state).toBe("failed");
    expect(builder.status.errors.join(" ")).not.toContain("/secret");
    expect(lines.join(" ")).toContain("/secret/path exploded");
  });

  it("recovers from a transient readFile error when the file returns unchanged or updated", async () => {
    const file = join(dir, "game.json");
    const backup = join(dir, "game.json.bak");
    const work = join(dir, "work");
    await mkdir(work);
    const builds: string[] = [];
    const builder = new GamePreviewBuilder(file, work, fakeDeps(builds), undefined);

    await writeFile(file, JSON.stringify({ valid: true, title: "one" }));
    await builder.check();
    expect(builder.status).toMatchObject({ build: 1, state: "ready", errors: [] });

    // Simulate atomic save / transient missing file across consecutive polls.
    await rename(file, backup);
    await builder.check();
    expect(builder.status).toMatchObject({ build: 1, state: "failed" });
    await builder.check();
    expect(builder.status).toMatchObject({ build: 1, state: "failed" });

    // Restore identical content: must recover to ready without getting stuck failed.
    await rename(backup, file);
    await builder.check();
    expect(builder.status).toMatchObject({ build: 1, state: "ready", errors: [] });
    expect(builds).toHaveLength(1);

    // Transient error followed by updated content must rebuild cleanly.
    await rename(file, backup);
    await builder.check();
    expect(builder.status.state).toBe("failed");
    await writeFile(file, JSON.stringify({ valid: true, title: "two" }));
    await builder.check();
    expect(builder.status).toMatchObject({ build: 2, state: "ready", errors: [] });
    expect(builds).toHaveLength(2);
  });
});

describe("game preview server", () => {
  let close: (() => Promise<void>) | undefined;
  afterEach(async () => { await close?.(); close = undefined; });

  async function serve(token?: string, onLog?: (line: string) => void) {
    const file = join(dir, "game.json");
    const work = join(dir, "work");
    await mkdir(work);
    await writeFile(file, JSON.stringify({ valid: true, title: "Room" }));
    const builder = new GamePreviewBuilder(file, work, fakeDeps([]), undefined);
    await builder.check();
    const started = await startGamePreviewServer({
      builder,
      name: "room.json",
      host: "127.0.0.1",
      port: 0,
      ...(token !== undefined && { token }),
      ...(onLog !== undefined && { onLog })
    });
    close = started.close;
    return { base: `http://127.0.0.1:${started.port}`, port: started.port, url: started.url, builder };
  }

  it("serves the shell, the status and the current build's files", async () => {
    const { base } = await serve();
    expect(await (await fetch(`${base}/`)).text()).toContain("room.json");
    expect(await (await fetch(`${base}/api/status`)).json()).toMatchObject({ build: 1, state: "ready" });
    const index = await fetch(`${base}/play/1/index.html`);
    expect(index.headers.get("content-type")).toMatch(/text\/html/);
    expect(await index.text()).toBe("<title>Room</title>");
    expect((await fetch(`${base}/play/1/index.html`, { method: "HEAD" })).status).toBe(200);
    expect((await fetch(`${base}/play/1/player.wasm`)).headers.get("content-type")).toBe("application/wasm");
    expect((await fetch(`${base}/play/2/index.html`)).status).toBe(404);
    expect((await fetch(`${base}/play/1/missing.js`)).status).toBe(404);
    expect((await fetch(`${base}/play/1/assets`)).status).toBe(404);
  });

  it("refuses paths outside the build directory", async () => {
    const { base } = await serve();
    await writeFile(join(dir, "work", "secret.txt"), "secret");
    for (const path of ["/play/1/..%2Fsecret.txt", "/play/1/%2E%2E/secret.txt", "/play/1/assets/..%2F..%2Fsecret.txt"]) {
      const response = await fetch(`${base}${path}`);
      expect(response.status, path).toBe(404);
    }
  });

  it("requires the token, then accepts its cookie, and returns 401 on malformed cookie encoding", async () => {
    const logs: string[] = [];
    const { base, url } = await serve("secret", (line) => logs.push(line));
    expect(url).toMatch(/\?token=secret$/);
    expect((await fetch(`${base}/api/status`)).status).toBe(401);
    expect((await fetch(`${base}/api/status`, { headers: { cookie: "nodetool_game_preview=%ZZ" } })).status).toBe(401);
    expect((await fetch(`${base}/api/status`, { headers: { cookie: "nodetool_game_preview=%E0%A4%A" } })).status).toBe(401);
    expect(logs).toEqual([]);
    const opened = await fetch(`${base}/?token=secret`);
    const cookie = opened.headers.get("set-cookie")?.split(";")[0] ?? "";
    expect((await fetch(`${base}/play/1/index.html`, { headers: { cookie } })).status).toBe(200);
  });

  it("returns 400 on a malformed request URL without crashing the server", async () => {
    const { base, port } = await serve();
    const rawResponse = await new Promise<string>((resolveResponse, reject) => {
      const socket = createConnection({ host: "127.0.0.1", port }, () => {
        socket.write("GET //[::1 HTTP/1.1\r\nHost: 127.0.0.1\r\nConnection: close\r\n\r\n");
      });
      let data = "";
      socket.setEncoding("utf8");
      socket.on("data", (chunk) => { data += chunk; });
      socket.on("end", () => resolveResponse(data));
      socket.on("error", reject);
    });
    expect(rawResponse).toContain("HTTP/1.1 400");
    expect((await fetch(`${base}/api/status`)).status).toBe(200);
  });

  it("handles file stream errors and early client disconnects without crashing", async () => {
    const logs: string[] = [];
    const { base, port, builder } = await serve(undefined, (line) => logs.push(line));
    const buildDir = builder.directory(1);
    expect(buildDir).not.toBeNull();
    const bigFile = join(buildDir!, "big.bin");
    await writeFile(bigFile, Buffer.alloc(512 * 1024, 0x61));

    // Abort client socket immediately after receiving the first bytes.
    await new Promise<void>((resolveDone, reject) => {
      const socket = createConnection({ host: "127.0.0.1", port }, () => {
        socket.write("GET /play/1/big.bin HTTP/1.1\r\nHost: 127.0.0.1\r\n\r\n");
      });
      socket.once("data", () => {
        socket.destroy();
        resolveDone();
      });
      socket.on("error", reject);
    });

    // Verify handler handles mid-stream sink failure without unhandled error.
    const handler = createGamePreviewHandler({ builder, name: "room.json", onLog: (line) => logs.push(line) });
    const failingRes = new Writable({
      write(_chunk, _enc, callback) {
        callback(new Error("simulated stream error"));
      }
    }) as unknown as ServerResponse;
    let headersSent = false;
    Object.defineProperty(failingRes, "headersSent", { get: () => headersSent });
    failingRes.writeHead = (() => {
      headersSent = true;
      return failingRes;
    }) as ServerResponse["writeHead"];
    await handler({ method: "GET", url: "/play/1/big.bin", headers: {} } as IncomingMessage, failingRes);
    expect(logs.some((line) => line.includes("simulated stream error"))).toBe(true);

    // When non-root, verify unreadable file returns 500 rather than crashing.
    if (process.getuid?.() !== 0) {
      const locked = join(buildDir!, "locked.bin");
      await writeFile(locked, "secret");
      await chmod(locked, 0o000);
      try {
        expect((await fetch(`${base}/play/1/locked.bin`)).status).toBe(500);
      } finally {
        await chmod(locked, 0o644);
      }
    }

    // Server remains healthy after errors.
    expect((await fetch(`${base}/api/status`)).status).toBe(200);
  });

  it("treats only loopback addresses as local", () => {
    expect(isLoopbackHost("127.0.0.1")).toBe(true);
    expect(isLoopbackHost("0.0.0.0")).toBe(false);
  });
});
