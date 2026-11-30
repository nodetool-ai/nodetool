import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { GamePreviewBuilder, isLoopbackHost, startGamePreviewServer, type GamePreviewDeps } from "../src/commands/game-preview.js";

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
});

describe("game preview server", () => {
  let close: (() => Promise<void>) | undefined;
  afterEach(async () => { await close?.(); close = undefined; });

  async function serve(token?: string) {
    const file = join(dir, "game.json");
    const work = join(dir, "work");
    await mkdir(work);
    await writeFile(file, JSON.stringify({ valid: true, title: "Room" }));
    const builder = new GamePreviewBuilder(file, work, fakeDeps([]), undefined);
    await builder.check();
    const started = await startGamePreviewServer({ builder, name: "room.json", host: "127.0.0.1", port: 0, ...(token !== undefined && { token }) });
    close = started.close;
    return { base: `http://127.0.0.1:${started.port}`, url: started.url };
  }

  it("serves the shell, the status and the current build's files", async () => {
    const { base } = await serve();
    expect(await (await fetch(`${base}/`)).text()).toContain("room.json");
    expect(await (await fetch(`${base}/api/status`)).json()).toMatchObject({ build: 1, state: "ready" });
    const index = await fetch(`${base}/play/1/index.html`);
    expect(index.headers.get("content-type")).toMatch(/text\/html/);
    expect(await index.text()).toBe("<title>Room</title>");
    expect((await fetch(`${base}/play/1/player.wasm`)).headers.get("content-type")).toBe("application/wasm");
    expect((await fetch(`${base}/play/2/index.html`)).status).toBe(404);
    expect((await fetch(`${base}/play/1/missing.js`)).status).toBe(404);
  });

  it("refuses paths outside the build directory", async () => {
    const { base } = await serve();
    await writeFile(join(dir, "work", "secret.txt"), "secret");
    for (const path of ["/play/1/..%2Fsecret.txt", "/play/1/%2E%2E/secret.txt", "/play/1/assets/..%2F..%2Fsecret.txt"]) {
      const response = await fetch(`${base}${path}`);
      expect(response.status, path).toBe(404);
    }
  });

  it("requires the token, then accepts its cookie", async () => {
    const { base, url } = await serve("secret");
    expect(url).toMatch(/\?token=secret$/);
    expect((await fetch(`${base}/api/status`)).status).toBe(401);
    const opened = await fetch(`${base}/?token=secret`);
    const cookie = opened.headers.get("set-cookie")?.split(";")[0] ?? "";
    expect((await fetch(`${base}/play/1/index.html`, { headers: { cookie } })).status).toBe(200);
  });

  it("treats only loopback addresses as local", () => {
    expect(isLoopbackHost("127.0.0.1")).toBe(true);
    expect(isLoopbackHost("0.0.0.0")).toBe(false);
  });
});
