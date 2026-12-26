/**
 * `nodetool generations preview` — serve a gallery of recorded media
 * generations, for reviewing what an agent made on a machine with no display.
 *
 * Each card shows a generation's saved images, videos and audio, its prompt,
 * provider and model, status, cost and error. The page polls the generation
 * record, so a running generation turns into its output as it settles.
 *
 * The server is plain `node:http`. `/asset/<id>` serves only assets that a
 * listed generation produced, from the local asset store.
 */
import { createReadStream, type ReadStream } from "node:fs";
import { stat } from "node:fs/promises";
import { randomBytes, timingSafeEqual } from "node:crypto";
import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import { extname } from "node:path";
import { pipeline } from "node:stream/promises";
import type { Command } from "commander";
import { isRecord, isString } from "@nodetool-ai/cli-common/predicates";

export const DEFAULT_GALLERY_PORT = 7792;
const COOKIE = "nodetool_gallery";

export interface GalleryAsset {
  id: string;
  name: string;
  contentType: string;
  kind: "image" | "video" | "audio" | "other";
}

export interface GalleryGeneration {
  id: string;
  status: string;
  provider: string;
  model: string;
  capability: string | null;
  cost: number | null;
  prompt: string | null;
  startedAt: string | null;
  durationSeconds: number | null;
  error: string | null;
  assets: GalleryAsset[];
}

export interface GalleryDeps {
  list: () => Promise<GalleryGeneration[]>;
  assetPath: (assetId: string) => Promise<string | null>;
}

export function assetKind(contentType: string): GalleryAsset["kind"] {
  if (contentType.startsWith("image/")) return "image";
  if (contentType.startsWith("video/")) return "video";
  if (contentType.startsWith("audio/")) return "audio";
  return "other";
}

/** The prompt a generation was asked for, from the common parameter names. */
export function promptOf(parameters: unknown): string | null {
  if (!isRecord(parameters)) return null;
  for (const key of ["prompt", "text", "description"]) {
    const value = parameters[key];
    if (isString(value) && value.trim() !== "") return value;
  }
  const input = parameters.input;
  return isRecord(input) ? promptOf(input) : null;
}

const FILE_TYPES: Record<string, string> = {
  ".png": "image/png", ".jpg": "image/jpeg", ".jpeg": "image/jpeg", ".webp": "image/webp", ".gif": "image/gif",
  ".mp4": "video/mp4", ".webm": "video/webm", ".mov": "video/quicktime",
  ".mp3": "audio/mpeg", ".wav": "audio/wav", ".ogg": "audio/ogg", ".m4a": "audio/mp4", ".flac": "audio/flac"
};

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

function send(res: ServerResponse, status: number, body: string, type: string): void {
  res.writeHead(status, { "Content-Type": type, "Content-Length": String(Buffer.byteLength(body)), "Cache-Control": "no-store", "X-Content-Type-Options": "nosniff" });
  res.end(body);
}

const sendJson = (res: ServerResponse, status: number, value: unknown): void =>
  send(res, status, JSON.stringify(value), "application/json; charset=utf-8");

async function pipeFileStream(stream: ReadStream, res: ServerResponse): Promise<void> {
  try {
    await pipeline(stream, res);
  } catch (error) {
    // Normal when a browser cancels a video seek or closes the connection mid-transfer.
    if (
      error instanceof Error &&
      "code" in error &&
      error.code === "ERR_STREAM_PREMATURE_CLOSE"
    ) {
      return;
    }
    throw error;
  }
}

/** Serve a file, honoring one `Range: bytes=a-b` so a video can seek. */
async function sendFile(req: IncomingMessage, res: ServerResponse, file: string, contentType: string): Promise<void> {
  const { size } = await stat(file);
  const type = contentType && contentType !== "application/octet-stream"
    ? contentType
    : FILE_TYPES[extname(file).toLowerCase()] ?? "application/octet-stream";
  const headers = { "Content-Type": type, "Accept-Ranges": "bytes", "Cache-Control": "no-store", "X-Content-Type-Options": "nosniff" };
  const range = /^bytes=(\d*)-(\d*)$/.exec(req.headers.range ?? "");
  if (range && (range[1] !== "" || range[2] !== "")) {
    const start = range[1] === "" ? Math.max(0, size - Number(range[2])) : Number(range[1]);
    const end = range[1] === "" || range[2] === "" ? size - 1 : Math.min(Number(range[2]), size - 1);
    if (start > end || start >= size) {
      res.writeHead(416, { "Content-Range": `bytes */${size}` });
      res.end();
      return;
    }
    res.writeHead(206, { ...headers, "Content-Range": `bytes ${start}-${end}/${size}`, "Content-Length": String(end - start + 1) });
    if (req.method === "HEAD") {
      res.end();
      return;
    }
    await pipeFileStream(createReadStream(file, { start, end }), res);
    return;
  }
  res.writeHead(200, { ...headers, "Content-Length": String(size) });
  if (req.method === "HEAD") {
    res.end();
    return;
  }
  await pipeFileStream(createReadStream(file), res);
}

export interface GalleryServerOptions extends GalleryDeps {
  title: string;
  token?: string;
  onLog?: (line: string) => void;
}

/** The request handler, separate from the listener so tests can drive it. */
export function createGalleryHandler(options: GalleryServerOptions): (req: IncomingMessage, res: ServerResponse) => Promise<void> {
  const log = options.onLog ?? (() => {});
  /** Assets of the generations the page last listed, by id. */
  let listed = new Map<string, GalleryAsset>();

  const refresh = async (): Promise<GalleryGeneration[]> => {
    const generations = await options.list();
    listed = new Map(generations.flatMap((generation) => generation.assets.map((asset) => [asset.id, asset] as const)));
    return generations;
  };

  return async (req, res) => {
    let pathname = req.url ?? "/";
    try {
      let url: URL;
      try {
        url = new URL(req.url ?? "/", "http://gallery.invalid");
      } catch {
        sendJson(res, 400, { error: "Invalid request URL." });
        return;
      }
      pathname = url.pathname;
      if (req.method !== "GET" && req.method !== "HEAD") {
        sendJson(res, 405, { error: "The gallery only answers GET." });
        return;
      }
      if (options.token !== undefined) {
        const given = url.searchParams.get("token");
        if (given !== null && sameToken(given, options.token)) {
          res.setHeader("Set-Cookie", `${COOKIE}=${encodeURIComponent(options.token)}; HttpOnly; SameSite=Strict; Path=/`);
        } else {
          const cookie = cookieToken(req);
          if (cookie === undefined || !sameToken(cookie, options.token)) {
            sendJson(res, 401, { error: "Open the URL the gallery command printed: it carries the access token." });
            return;
          }
        }
      }
      if (url.pathname === "/") {
        send(res, 200, galleryPage(options.title), "text/html; charset=utf-8");
        return;
      }
      if (url.pathname === "/api/generations") {
        const generations = await refresh();
        const totalCost = generations.reduce((sum, generation) => sum + (generation.cost ?? 0), 0);
        sendJson(res, 200, { generations, totalCost });
        return;
      }
      const match = /^\/asset\/([A-Za-z0-9_-]{1,128})$/.exec(url.pathname);
      if (match) {
        const assetId = match[1] ?? "";
        if (!listed.has(assetId)) await refresh();
        const asset = listed.get(assetId);
        if (!asset) {
          sendJson(res, 404, { error: `Asset ${assetId} is not an output of a listed generation.` });
          return;
        }
        const file = await options.assetPath(assetId);
        if (!file) {
          sendJson(res, 404, { error: `Asset ${assetId} has no local file.` });
          return;
        }
        await sendFile(req, res, file, asset.contentType);
        return;
      }
      sendJson(res, 404, { error: `No route for ${url.pathname}.` });
    } catch (error) {
      log(`Error on ${pathname}: ${error instanceof Error ? error.message : String(error)}`);
      if (!res.headersSent) sendJson(res, 500, { error: "The gallery failed. The terminal running nodetool generations preview shows the error." });
      else if (!res.writableEnded && !res.destroyed) res.end();
    }
  };
}

export async function startGalleryServer(
  options: GalleryServerOptions & { host: string; port: number }
): Promise<{ server: Server; url: string; port: number; close: () => Promise<void> }> {
  const handler = createGalleryHandler(options);
  const server = createServer((req, res) => {
    void handler(req, res).catch((error) => {
      options.onLog?.(`Error on ${req.url ?? "/"}: ${error instanceof Error ? error.message : String(error)}`);
      if (!res.headersSent) sendJson(res, 500, { error: "The gallery failed. The terminal running nodetool generations preview shows the error." });
      else if (!res.writableEnded && !res.destroyed) res.end();
    });
  });
  await new Promise<void>((resolve, reject) => {
    server.once("error", reject);
    server.listen(options.port, options.host, () => {
      server.off("error", reject);
      resolve();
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

/** Whether `host` only accepts connections from this machine. */
export function isLoopbackHost(host: string): boolean {
  return host === "localhost" || host === "::1" || /^127\.\d+\.\d+\.\d+$/.test(host);
}

function galleryPage(title: string): string {
  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>NodeTool generations</title>
<style>
:root { color-scheme: dark; --bg: #111317; --panel: #1a1d23; --line: #2a2f38; --text: #e6e8eb; --muted: #9aa1ab; --error: #ff6b6b; --ok: #6bd49a; --warn: #f3b24e; }
* { box-sizing: border-box; }
body { margin: 0; background: var(--bg); color: var(--text); font: 14px/1.45 system-ui, -apple-system, "Segoe UI", sans-serif; }
header { padding: 12px 16px; border-bottom: 1px solid var(--line); display: flex; flex-wrap: wrap; gap: 4px 16px; align-items: baseline; }
h1 { font-size: 16px; font-weight: 600; margin: 0; }
.muted { color: var(--muted); }
main { padding: 16px; max-width: 1400px; margin: 0 auto; display: grid; grid-template-columns: repeat(auto-fill, minmax(280px, 1fr)); gap: 12px; }
.card { background: var(--panel); border: 1px solid var(--line); border-radius: 8px; overflow: hidden; display: grid; align-content: start; min-width: 0; }
.media { background: #000; display: grid; gap: 2px; }
.media img, .media video { width: 100%; max-height: 360px; object-fit: contain; display: block; background: #000; }
.media audio { width: 100%; display: block; }
.placeholder { aspect-ratio: 16 / 9; display: flex; align-items: center; justify-content: center; color: var(--muted); font-size: 12px; padding: 8px; text-align: center; }
.body { padding: 8px 10px; display: grid; gap: 4px; }
.meta { display: flex; flex-wrap: wrap; justify-content: space-between; gap: 0 8px; font-size: 12px; color: var(--muted); }
.status-completed { color: var(--ok); }
.status-failed, .status-needs_attention, .status-interrupted { color: var(--error); }
.status-running, .status-pending, .status-recovering { color: var(--warn); }
.prompt { white-space: pre-wrap; overflow-wrap: anywhere; max-height: 7.5em; overflow: auto; }
.error { color: var(--error); font-size: 12px; overflow-wrap: anywhere; }
.empty { grid-column: 1 / -1; color: var(--muted); padding: 24px; text-align: center; }
</style>
</head>
<body>
<header><h1 id="title"></h1><span id="summary" class="muted">Loading…</span></header>
<main id="main"></main>
<script>
"use strict";
document.getElementById("title").textContent = ${JSON.stringify(title)};
const main = document.getElementById("main");
const summary = document.getElementById("summary");
const el = (tag, props, children) => { const node = document.createElement(tag); Object.assign(node, props || {}); for (const c of children || []) node.append(c); return node; };
const money = (n) => n == null ? "unpriced" : "$" + n.toFixed(4);
let last = "";
let cards = new Map();
function card(g) {
  const media = el("div", { className: "media" });
  for (const a of g.assets) {
    const src = "/asset/" + a.id;
    if (a.kind === "image") media.append(el("img", { src, alt: a.name, loading: "lazy" }));
    else if (a.kind === "video") media.append(el("video", { src, controls: true, preload: "metadata", loop: true, muted: true }));
    else if (a.kind === "audio") media.append(el("audio", { src, controls: true, preload: "none" }));
    else media.append(el("a", { href: src, textContent: a.name, className: "placeholder" }));
  }
  if (!g.assets.length) media.append(el("div", { className: "placeholder", textContent: g.status === "completed" ? "No saved output" : g.status }));
  const body = el("div", { className: "body" }, [
    el("div", { className: "meta" }, [
      el("span", { className: "status-" + g.status, textContent: g.status }),
      el("span", { textContent: money(g.cost) + (g.durationSeconds ? " · " + g.durationSeconds.toFixed(1) + "s" : "") })
    ]),
    el("div", { className: "meta" }, [
      el("span", { textContent: g.provider + " / " + g.model }),
      el("span", { textContent: g.startedAt ? new Date(g.startedAt).toLocaleString() : "" })
    ])
  ]);
  if (g.prompt) body.append(el("div", { className: "prompt", textContent: g.prompt }));
  if (g.error) body.append(el("div", { className: "error", textContent: g.error }));
  body.append(el("div", { className: "muted", style: "font-size: 11px", textContent: g.id }));
  return el("article", { className: "card" }, [media, body]);
}
async function poll() {
  try {
    const response = await fetch("/api/generations", { cache: "no-store" });
    const data = await response.json();
    if (!response.ok) throw new Error(data.error || response.statusText);
    const signature = JSON.stringify(data);
    if (signature !== last) {
      last = signature;
      const running = data.generations.filter((g) => ["pending", "running", "recovering"].includes(g.status)).length;
      summary.textContent = data.generations.length + " generations · " + money(data.totalCost) + (running ? " · " + running + " in progress" : "");
      // Keep the cards that did not change, so a playing video keeps playing.
      const next = new Map();
      for (const g of data.generations) {
        const sig = JSON.stringify(g);
        const old = cards.get(g.id);
        next.set(g.id, old && old.sig === sig ? old : { sig, node: card(g) });
      }
      cards = next;
      main.replaceChildren(...(data.generations.length ? [...next.values()].map((c) => c.node) : [el("div", { className: "empty", textContent: "No generations recorded yet. This page updates when one starts." })]));
    }
  } catch (error) {
    summary.textContent = error.message;
  }
  setTimeout(poll, 3000);
}
poll();
</script>
</body>
</html>`;
}

export interface GalleryCliOptions {
  status?: string;
  provider?: string;
  capability?: string;
  threadId?: string;
  jobId?: string;
  since?: string;
  limit: string;
  host: string;
  port: string;
  token?: string;
  json?: boolean;
}

/**
 * Register `generations preview`. `createDeps` builds the database-backed
 * list and asset lookup for the parsed filters.
 */
export function registerGenerationsPreviewCommand(
  generations: Command,
  createDeps: (filters: { status?: string; provider?: string; capability?: string; threadId?: string; jobId?: string; since?: string; limit: number }) => Promise<GalleryDeps>
): void {
  generations
    .command("preview")
    .description("Serve a gallery of generations with their images, videos and audio, newest first, that updates while generations run. For machines with no display. Stop with Ctrl+C")
    .option("--status <status>", "pending, running, recovering, completed, failed, cancelled, needs_attention, interrupted")
    .option("--provider <name>", "Filter by provider")
    .option("--capability <name>", "Filter by capability, e.g. text_to_video")
    .option("--thread-id <id>", "Only generations a chat thread asked for")
    .option("--job-id <id>", "Only generations a workflow run asked for")
    .option("--since <iso>", "Only generations created at or after this time")
    .option("--limit <n>", "Most generations to show", "60")
    .option("--host <host>", "Listen address. Use 0.0.0.0 to reach it from another machine, which turns on a token", "127.0.0.1")
    .option("--port <port>", "Listen port, or 0 for any free port", String(DEFAULT_GALLERY_PORT))
    .option("--token <token>", "Require this access token (default: a random token when --host is not loopback)")
    .option("--json", "Print {url, port, token} as one JSON line when the server is ready")
    .action(async (opts: GalleryCliOptions) => {
      try {
        const limit = Number(opts.limit);
        if (!Number.isInteger(limit) || limit < 1 || limit > 500) {
          throw new Error(`--limit must be a whole number from 1 to 500 (got "${opts.limit}").`);
        }
        const port = Number(opts.port);
        if (!Number.isInteger(port) || port < 0 || port > 65535) {
          throw new Error(`--port must be a whole number from 0 to 65535 (got "${opts.port}").`);
        }
        if (opts.token !== undefined && opts.token.trim() === "") {
          throw new Error("--token must not be empty.");
        }
        const token = opts.token ?? (isLoopbackHost(opts.host) ? undefined : randomBytes(16).toString("hex"));
        const deps = await createDeps({
          limit,
          ...(opts.status && { status: opts.status }),
          ...(opts.provider && { provider: opts.provider }),
          ...(opts.capability && { capability: opts.capability }),
          ...(opts.threadId && { threadId: opts.threadId }),
          ...(opts.jobId && { jobId: opts.jobId }),
          ...(opts.since && { since: opts.since })
        });
        const filters = [opts.status, opts.provider, opts.capability, opts.threadId && `thread ${opts.threadId}`, opts.jobId && `job ${opts.jobId}`, opts.since && `since ${opts.since}`].filter(Boolean);
        const started = await startGalleryServer({
          ...deps,
          title: filters.length ? `Generations · ${filters.join(" · ")}` : "Generations",
          host: opts.host,
          port,
          onLog: (line) => { process.stderr.write(`${line}\n`); },
          ...(token !== undefined && { token })
        }).catch((error: unknown) => {
          if (error instanceof Error && "code" in error && error.code === "EADDRINUSE") {
            throw new Error(`Port ${port} is already in use. Pass --port with another port, or --port 0 for any free one.`);
          }
          throw error;
        });
        const stop = (): void => { void started.close().finally(() => process.exit(0)); };
        process.once("SIGINT", stop);
        process.once("SIGTERM", stop);
        if (opts.json) {
          process.stdout.write(`${JSON.stringify({ url: started.url, port: started.port, token: token ?? null })}\n`);
        } else {
          process.stdout.write(`Generations gallery at ${started.url}\n`);
          process.stdout.write(isLoopbackHost(opts.host)
            ? `From another machine, forward the port first: ssh -N -L ${started.port}:127.0.0.1:${started.port} <this-host>\n`
            : "Anyone who can reach this address and has the token can view the gallery.\n");
          process.stdout.write("Stop with Ctrl+C.\n");
        }
      } catch (error) {
        process.stderr.write(`${error instanceof Error ? error.message : String(error)}\n`);
        process.exit(1);
      }
    });
}
