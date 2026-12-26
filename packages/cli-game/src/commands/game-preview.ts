/**
 * `nodetool game preview` — build a game's standalone web player and serve
 * it, so a person can play a game an agent is building on a machine with no
 * display.
 *
 * The command watches the game file. Each change that validates is built into
 * a fresh directory with the same code as `nodetool game build`, and the page
 * swaps its player frame to the new build. A change that does not validate
 * keeps the last good build playing and shows the validation errors.
 *
 * The server is plain `node:http`. It serves a shell page, a status route, and
 * the files of the current build under `/play/<build>/`.
 */
import { createHash, randomBytes, timingSafeEqual } from "node:crypto";
import { mkdtemp, open, readFile, rm, type FileHandle } from "node:fs/promises";
import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import { tmpdir } from "node:os";
import { extname, join, resolve, sep } from "node:path";
import { pipeline } from "node:stream/promises";
import type { Command } from "commander";
import { printCommandError } from "@nodetool-ai/pack-manager/command-errors";
import { isString } from "@nodetool-ai/cli-common/predicates";

export const DEFAULT_GAME_PREVIEW_PORT = 7791;

export interface GamePreviewDeps<D> {
  /** Read and validate the game file. */
  load: (path: string) => Promise<{ document: D | null; errors: string[] }>;
  /** Build the standalone web player for `document` into the empty `outputDir`. */
  build: (document: D, outputDir: string, assetsDir: string | undefined) => Promise<unknown>;
}

/** What the shell page polls. */
export interface GamePreviewStatus {
  /** Increments on every successful build. 0 until the first one. */
  build: number;
  state: "building" | "ready" | "invalid" | "failed";
  /** Validation errors of the latest change, when it did not validate. */
  errors: string[];
  updatedAt: string;
}

const COOKIE = "nodetool_game_preview";

const CONTENT_TYPES: Record<string, string> = {
  ".html": "text/html; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".mjs": "text/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".wasm": "application/wasm",
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".webp": "image/webp",
  ".gif": "image/gif",
  ".svg": "image/svg+xml",
  ".mp3": "audio/mpeg",
  ".ogg": "audio/ogg",
  ".wav": "audio/wav",
  ".m4a": "audio/mp4",
  ".mp4": "video/mp4",
  ".webm": "video/webm",
  ".glb": "model/gltf-binary",
  ".gltf": "model/gltf+json",
  ".bin": "application/octet-stream",
  ".ktx2": "image/ktx2",
  ".woff2": "font/woff2",
  ".ttf": "font/ttf",
  ".otf": "font/otf"
};

/** Whether `host` only accepts connections from this machine. */
export function isLoopbackHost(host: string): boolean {
  return host === "localhost" || host === "::1" || /^127\.\d+\.\d+\.\d+$/.test(host);
}

function sameToken(given: string, expected: string): boolean {
  const a = Buffer.from(given);
  const b = Buffer.from(expected);
  return a.length === b.length && timingSafeEqual(a, b);
}

function cookieToken(req: IncomingMessage): string | undefined {
  for (const part of (req.headers.cookie ?? "").split(";")) {
    const [name, ...rest] = part.trim().split("=");
    if (name === COOKIE) {
      try {
        return decodeURIComponent(rest.join("="));
      } catch {
        return undefined;
      }
    }
  }
  return undefined;
}

/**
 * Rebuild the game when its file changes. Builds run one at a time; a change
 * that lands during a build is picked up by the next check.
 */
export class GamePreviewBuilder<D> {
  status: GamePreviewStatus = { build: 0, state: "building", errors: [], updatedAt: new Date().toISOString() };
  private lastHash: string | null = null;
  private statusBeforeReadError: GamePreviewStatus | null = null;
  private running: Promise<void> | null = null;
  private readonly dirs = new Map<number, string>();

  constructor(
    private readonly file: string,
    private readonly workDir: string,
    private readonly deps: GamePreviewDeps<D>,
    private readonly assetsDir: string | undefined,
    private readonly log: (line: string) => void = () => {}
  ) {}

  /** The directory of a build that is still kept, or null. */
  directory(build: number): string | null {
    return this.dirs.get(build) ?? null;
  }

  /** Build when the file's bytes changed since the last check. */
  check(): Promise<void> {
    this.running ??= this.checkOnce().finally(() => { this.running = null; });
    return this.running;
  }

  private set(state: GamePreviewStatus["state"], errors: string[] = []): void {
    this.status = { build: this.status.build, state, errors, updatedAt: new Date().toISOString() };
  }

  private async checkOnce(): Promise<void> {
    let bytes: Buffer;
    try {
      bytes = await readFile(this.file);
    } catch (error) {
      this.log(`Cannot read ${this.file}: ${error instanceof Error ? error.message : String(error)}`);
      this.statusBeforeReadError ??= this.status;
      this.set("failed", [`The game file cannot be read. See the terminal for the error.`]);
      return;
    }
    const hash = createHash("sha256").update(bytes).digest("hex");
    if (hash === this.lastHash) {
      if (this.statusBeforeReadError !== null) {
        this.status = { ...this.statusBeforeReadError, updatedAt: new Date().toISOString() };
        this.statusBeforeReadError = null;
      }
      return;
    }
    this.statusBeforeReadError = null;
    this.lastHash = hash;
    this.set("building");
    let loaded: { document: D | null; errors: string[] };
    try {
      loaded = await this.deps.load(this.file);
    } catch (error) {
      this.log(`Cannot load ${this.file}: ${error instanceof Error ? error.message : String(error)}`);
      this.set("invalid", ["The game file is not a readable game document. See the terminal for the error."]);
      return;
    }
    if (!loaded.document) {
      this.set("invalid", loaded.errors);
      return;
    }
    const next = this.status.build + 1;
    const outputDir = join(this.workDir, `build-${next}`);
    const started = Date.now();
    try {
      await this.deps.build(loaded.document, outputDir, this.assetsDir);
    } catch (error) {
      this.log(`Build failed: ${error instanceof Error ? error.message : String(error)}`);
      await rm(outputDir, { recursive: true, force: true });
      this.set("failed", ["The build failed. See the terminal for the error."]);
      return;
    }
    this.dirs.set(next, outputDir);
    // Keep the previous build so a page still loading it finishes; drop older ones.
    for (const [build, dir] of this.dirs) {
      if (build < next - 1) {
        this.dirs.delete(build);
        await rm(dir, { recursive: true, force: true });
      }
    }
    this.status = { build: next, state: "ready", errors: [], updatedAt: new Date().toISOString() };
    this.log(`Built game (build ${next}) in ${((Date.now() - started) / 1000).toFixed(1)}s`);
  }
}

function shellPage(name: string): string {
  const title = JSON.stringify(name);
  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>NodeTool game preview</title>
<style>
:root { color-scheme: dark; --bg: #111317; --line: #2a2f38; --text: #e6e8eb; --muted: #9aa1ab; --error: #ff6b6b; --ok: #6bd49a; }
* { box-sizing: border-box; }
html, body { margin: 0; height: 100%; background: var(--bg); color: var(--text); font: 14px/1.45 system-ui, -apple-system, "Segoe UI", sans-serif; }
body { display: flex; flex-direction: column; }
#stage { flex: 1; min-height: 0; }
header { padding: 8px 16px; border-bottom: 1px solid var(--line); display: flex; flex-wrap: wrap; gap: 4px 16px; align-items: baseline; }
h1 { font-size: 15px; font-weight: 600; margin: 0; }
#state { color: var(--muted); }
#state.ready { color: var(--ok); }
#state.invalid, #state.failed { color: var(--error); }
#errors { margin: 0; padding: 8px 16px 8px 32px; color: var(--error); border-bottom: 1px solid var(--line); }
#errors:empty { display: none; }
iframe { width: 100%; height: 100%; border: 0; display: block; background: #000; }
#empty { padding: 16px; color: var(--muted); }
</style>
</head>
<body>
<header><h1 id="title"></h1><span id="state">Building…</span><span class="muted" id="hint" style="color: var(--muted)">Click the game to give it the keyboard.</span></header>
<ul id="errors"></ul>
<div id="stage"><div id="empty">Building the web player…</div></div>
<script>
"use strict";
document.getElementById("title").textContent = ${title};
const stateEl = document.getElementById("state");
const errorsEl = document.getElementById("errors");
const stage = document.getElementById("stage");
let shown = 0;
const labels = { building: "Building…", ready: "Up to date", invalid: "Latest change does not validate. Still playing the last good build.", failed: "Latest build failed. Still playing the last good build." };
async function poll() {
  try {
    const response = await fetch("/api/status", { cache: "no-store" });
    const status = await response.json();
    stateEl.textContent = (labels[status.state] || status.state) + (status.build ? " · build " + status.build : "");
    stateEl.className = status.state;
    errorsEl.replaceChildren(...status.errors.map((text) => { const li = document.createElement("li"); li.textContent = text; return li; }));
    if (status.build && status.build !== shown) {
      shown = status.build;
      const frame = document.createElement("iframe");
      frame.title = "Game";
      frame.src = "/play/" + status.build + "/index.html";
      frame.allow = "fullscreen; gamepad; autoplay";
      stage.replaceChildren(frame);
      frame.addEventListener("load", () => frame.focus());
    }
  } catch (error) {
    stateEl.textContent = "Preview server unreachable";
    stateEl.className = "failed";
  }
  setTimeout(poll, 1000);
}
poll();
</script>
</body>
</html>`;
}

export interface GamePreviewServerOptions {
  builder: { readonly status: GamePreviewStatus; directory(build: number): string | null };
  name: string;
  token?: string;
  onLog?: (line: string) => void;
}

/** The request handler, separate from the listener so tests can drive it. */
export function createGamePreviewHandler(options: GamePreviewServerOptions): (req: IncomingMessage, res: ServerResponse) => Promise<void> {
  const log = options.onLog ?? (() => {});
  const send = (res: ServerResponse, status: number, body: string, type: string): void => {
    res.writeHead(status, { "Content-Type": type, "Content-Length": String(Buffer.byteLength(body)), "Cache-Control": "no-store", "X-Content-Type-Options": "nosniff" });
    res.end(body);
  };
  const sendError = (res: ServerResponse, status: number, message: string): void =>
    send(res, status, JSON.stringify({ error: message }), "application/json; charset=utf-8");

  return async (req, res) => {
    let url: URL;
    try {
      url = new URL(req.url ?? "/", "http://preview.invalid");
    } catch {
      sendError(res, 400, "The request URL is not valid.");
      return;
    }
    try {
      if (req.method !== "GET" && req.method !== "HEAD") {
        sendError(res, 405, "The preview server only answers GET.");
        return;
      }
      if (options.token !== undefined) {
        const given = url.searchParams.get("token");
        if (given !== null && sameToken(given, options.token)) {
          res.setHeader("Set-Cookie", `${COOKIE}=${encodeURIComponent(options.token)}; HttpOnly; SameSite=Strict; Path=/`);
        } else {
          const cookie = cookieToken(req);
          if (cookie === undefined || !sameToken(cookie, options.token)) {
            sendError(res, 401, "Open the URL the preview command printed: it carries the access token.");
            return;
          }
        }
      }
      if (url.pathname === "/") {
        send(res, 200, shellPage(options.name), "text/html; charset=utf-8");
        return;
      }
      if (url.pathname === "/api/status") {
        send(res, 200, JSON.stringify(options.builder.status), "application/json; charset=utf-8");
        return;
      }
      const match = /^\/play\/(\d+)\/(.*)$/.exec(url.pathname);
      const root = match ? options.builder.directory(Number(match[1])) : null;
      if (!match || !root) {
        sendError(res, 404, `No route for ${url.pathname}.`);
        return;
      }
      let relative: string;
      try {
        relative = decodeURIComponent(match[2] || "index.html");
      } catch {
        sendError(res, 400, "The path is not valid URL encoding.");
        return;
      }
      const file = resolve(root, relative);
      if (!file.startsWith(root + sep)) {
        sendError(res, 404, `No route for ${url.pathname}.`);
        return;
      }
      let handle: FileHandle | undefined;
      try {
        handle = await open(file, "r");
        const info = await handle.stat();
        if (!info.isFile()) {
          await handle.close();
          handle = undefined;
          sendError(res, 404, `No file ${relative} in build ${match[1]}.`);
          return;
        }
        res.writeHead(200, {
          "Content-Type": CONTENT_TYPES[extname(file).toLowerCase()] ?? "application/octet-stream",
          "Content-Length": String(info.size),
          "Cache-Control": "no-store",
          "X-Content-Type-Options": "nosniff"
        });
        if (req.method === "HEAD") {
          await handle.close();
          handle = undefined;
          res.end();
          return;
        }
        const stream = handle.createReadStream();
        handle = undefined;
        await pipeline(stream, res);
      } catch (error) {
        if (handle !== undefined) {
          await handle.close().catch(() => {});
        }
        const code = error instanceof Error && "code" in error ? error.code : undefined;
        if (code === "ENOENT" || code === "ENOTDIR" || code === "EISDIR") {
          if (!res.headersSent) {
            sendError(res, 404, `No file ${relative} in build ${match[1]}.`);
          }
          return;
        }
        if (code === "ERR_STREAM_PREMATURE_CLOSE") {
          return;
        }
        throw error;
      }
    } catch (error) {
      log(`Error on ${url.pathname}: ${error instanceof Error ? error.message : String(error)}`);
      if (!res.headersSent) sendError(res, 500, "The preview failed. The terminal running nodetool game preview shows the error.");
      else if (!res.destroyed) res.end();
    }
  };
}

export async function startGamePreviewServer(
  options: GamePreviewServerOptions & { host: string; port: number }
): Promise<{ server: Server; url: string; port: number; close: () => Promise<void> }> {
  const handler = createGamePreviewHandler(options);
  const server = createServer((req, res) => {
    void handler(req, res).catch((error: unknown) => {
      options.onLog?.(`Error on ${req.url ?? "/"}: ${error instanceof Error ? error.message : String(error)}`);
      if (!res.headersSent) {
        res.writeHead(500, { "Content-Type": "application/json; charset=utf-8", "Cache-Control": "no-store", "X-Content-Type-Options": "nosniff" });
        res.end(JSON.stringify({ error: "The preview failed. The terminal running nodetool game preview shows the error." }));
      } else if (!res.destroyed) {
        res.end();
      }
    });
  });
  await new Promise<void>((resolveListen, reject) => {
    server.once("error", reject);
    server.listen(options.port, options.host, () => {
      server.off("error", reject);
      resolveListen();
    });
  });
  const address = server.address();
  const port = address === null || isString(address) ? options.port : address.port;
  const host = options.host.includes(":") ? `[${options.host}]` : options.host;
  const query = options.token === undefined ? "" : `?token=${encodeURIComponent(options.token)}`;
  return {
    server,
    url: `http://${host}:${port}/${query}`,
    port,
    close: () => new Promise((done) => { server.close(() => done()); server.closeAllConnections(); })
  };
}

interface GamePreviewCliOptions {
  assetsDir?: string;
  host: string;
  port: string;
  token?: string;
  json?: boolean;
}

export function registerGamePreviewCommand<D>(game: Command, deps: GamePreviewDeps<D>): void {
  game
    .command("preview <game_file>")
    .description("Build the game's web player and serve it to play in a browser, rebuilding when the file changes. For machines with no display. Stop with Ctrl+C")
    .option("--assets-dir <directory>", "Local media files named <full-asset-id>.<extension>")
    .option("--host <host>", "Listen address. Use 0.0.0.0 to reach it from another machine, which turns on a token", "127.0.0.1")
    .option("--port <port>", "Listen port, or 0 for any free port", String(DEFAULT_GAME_PREVIEW_PORT))
    .option("--token <token>", "Require this access token (default: a random token when --host is not loopback)")
    .option("--json", "Print {url, port, token, build, state} as one JSON line when the server is ready")
    .action(async (path: string, options: GamePreviewCliOptions) => {
      try {
        const port = Number(options.port);
        if (!Number.isInteger(port) || port < 0 || port > 65535) {
          throw new Error(`--port must be a whole number from 0 to 65535 (got "${options.port}").`);
        }
        if (options.token !== undefined && options.token.trim() === "") {
          throw new Error("--token must not be empty.");
        }
        const token = options.token ?? (isLoopbackHost(options.host) ? undefined : randomBytes(16).toString("hex"));
        const file = resolve(path);
        const workDir = await mkdtemp(join(tmpdir(), "nodetool-game-preview-"));
        const log = (line: string): void => { process.stderr.write(`${line}\n`); };
        const builder = new GamePreviewBuilder(file, workDir, deps, options.assetsDir, log);
        await builder.check();
        if (builder.status.state === "failed" && builder.status.build === 0) {
          await rm(workDir, { recursive: true, force: true });
          throw new Error(`The first build of ${path} failed. The error is above.`);
        }
        const name = file.split(sep).pop() ?? path;
        const started = await startGamePreviewServer({
          builder, name, host: options.host, port, onLog: log, ...(token !== undefined && { token })
        }).catch(async (error: unknown) => {
          await rm(workDir, { recursive: true, force: true });
          if (error instanceof Error && "code" in error && error.code === "EADDRINUSE") {
            throw new Error(`Port ${port} is already in use. Pass --port with another port, or --port 0 for any free one.`);
          }
          throw error;
        });
        const timer = setInterval(() => { void builder.check(); }, 1000);
        const stop = (): void => {
          clearInterval(timer);
          void started.close().finally(() => rm(workDir, { recursive: true, force: true }).finally(() => process.exit(0)));
        };
        process.once("SIGINT", stop);
        process.once("SIGTERM", stop);
        if (options.json) {
          process.stdout.write(`${JSON.stringify({ url: started.url, port: started.port, token: token ?? null, build: builder.status.build, state: builder.status.state })}\n`);
        } else {
          process.stdout.write(`Playing ${name} at ${started.url}\n`);
          for (const error of builder.status.errors) process.stdout.write(`  ${error}\n`);
          process.stdout.write(isLoopbackHost(options.host)
            ? `From another machine, forward the port first: ssh -N -L ${started.port}:127.0.0.1:${started.port} <this-host>\n`
            : "Anyone who can reach this address and has the token can play the preview.\n");
          process.stdout.write("The page rebuilds when the game file changes. Stop with Ctrl+C.\n");
        }
      } catch (error) {
        process.exitCode = printCommandError(error, options.json);
      }
    });
}
