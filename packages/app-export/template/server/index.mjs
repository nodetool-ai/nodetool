/**
 * The app's server: one process, one port.
 *
 *   POST /api/run           run one of the app's workflows or JS scripts,
 *                           streamed as SSE
 *   POST /api/upload        store a file the user picked, answer its URL
 *   GET  /api/models        models the configured providers offer, by kind
 *   GET  /api/storage/<key> serve stored uploads and run outputs
 *   GET  /api/package-assets/<package>/<path>
 *                           serve the sample files copied under assets/
 *   everything else        the UI (Vite in dev, `dist/` after `npm run build`)
 *
 * It listens on 127.0.0.1 unless HOST says otherwise. Every run spends the
 * provider keys in `.env`, so think before exposing it to a network.
 */
import { existsSync } from "node:fs";
import { mkdir, readFile } from "node:fs/promises";
import { createServer } from "node:http";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { randomUUID } from "node:crypto";
import {
  decodeRelativePath,
  parseRequestUrl,
  sendJson,
  serveContainedFile
} from "./http-files.mjs";

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");
if (existsSync(join(ROOT, ".env"))) {
  process.loadEnvFile(join(ROOT, ".env"));
}

const DEV = process.argv.includes("--dev");
const PORT = Number(process.env.PORT ?? 5180);
const HOST = process.env.HOST ?? "127.0.0.1";
const DATA_DIR = resolve(ROOT, process.env.NODETOOL_DATA_DIR ?? ".nodetool-data");
const MAX_UPLOAD_BYTES = Number(process.env.MAX_UPLOAD_MB ?? 200) * 1024 * 1024;

await mkdir(DATA_DIR, { recursive: true });
const { createRunner } = await import("./runner.mjs");
const runner = createRunner({ root: ROOT, dataDir: DATA_DIR });
const { createModelCatalog } = await import("./models.mjs");
const models = createModelCatalog();

async function readBody(req, limit) {
  const chunks = [];
  let size = 0;
  for await (const chunk of req) {
    size += chunk.length;
    if (size > limit) {
      throw new Error(`Body exceeds ${Math.round(limit / 1024 / 1024)} MB`);
    }
    chunks.push(chunk);
  }
  return Buffer.concat(chunks);
}

async function handleRun(req, res) {
  let body;
  try {
    body = JSON.parse((await readBody(req, MAX_UPLOAD_BYTES)).toString("utf8"));
  } catch {
    sendJson(res, 400, { error: "invalid_json" });
    return;
  }
  const workflow = typeof body?.workflow === "string" ? body.workflow : null;
  const script = typeof body?.script === "string" ? body.script : null;
  if (!workflow && !script) {
    sendJson(res, 400, { error: "missing_workflow" });
    return;
  }
  const jobId = typeof body.job_id === "string" ? body.job_id : randomUUID();
  const abort = new AbortController();
  res.on("close", () => {
    if (!res.writableEnded) abort.abort();
  });
  res.writeHead(200, {
    "content-type": "text/event-stream; charset=utf-8",
    "cache-control": "no-cache, no-transform",
    connection: "keep-alive"
  });
  const send = (message) => {
    if (!res.writableEnded) res.write(`data: ${JSON.stringify(message)}\n\n`);
  };
  try {
    const request = { params: body.params, propertyOverrides: body.property_overrides, operationId: body.operation_id, jobId, signal: abort.signal, send };
    if (script) await runner.runScript({ ...request, scriptKey: script });
    else await runner.run({ ...request, workflowKey: workflow });
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    console.error(`[run ${jobId}] ${message}`);
    send({ type: "job_update", status: "failed", job_id: jobId, error: message });
  } finally {
    res.end();
  }
}

async function handleUpload(req, res, url) {
  const name = (url.searchParams.get("name") ?? "upload").replace(/[^A-Za-z0-9._-]+/g, "_");
  const contentType = req.headers["content-type"] ?? "application/octet-stream";
  try {
    const bytes = await readBody(req, MAX_UPLOAD_BYTES);
    const key = `uploads/${randomUUID()}-${name}`;
    await runner.storage.store(key, bytes, contentType);
    sendJson(res, 200, { uri: `/api/storage/${key}`, content_type: contentType });
  } catch (error) {
    sendJson(res, 413, { error: error instanceof Error ? error.message : String(error) });
  }
}

let vite = null;
if (DEV) {
  const { createServer: createViteServer } = await import("vite");
  vite = await createViteServer({
    root: ROOT,
    server: { middlewareMode: true },
    appType: "spa"
  });
}

const DIST = join(ROOT, "dist");

const server = createServer(async (req, res) => {
  try {
    const url = parseRequestUrl(req.url);
    if (!url) {
      sendJson(res, 400, { error: "invalid_url" });
      return;
    }
    if (url.pathname === "/api/run" && req.method === "POST") {
      await handleRun(req, res);
      return;
    }
    if (url.pathname === "/api/upload" && req.method === "POST") {
      await handleUpload(req, res, url);
      return;
    }
    if (url.pathname === "/api/models" && req.method === "GET") {
      const kind = url.searchParams.get("kind") ?? "";
      const task = url.searchParams.get("task") || undefined;
      sendJson(res, 200, { models: await models.list(kind, task) });
      return;
    }
    if (url.pathname.startsWith("/api/storage/") && req.method === "GET") {
      const key = decodeRelativePath(url.pathname.slice("/api/storage/".length));
      if (key === null) {
        sendJson(res, 400, { error: "invalid_path" });
        return;
      }
      await serveContainedFile(res, runner.storage.rootDir, key, { untrusted: true });
      return;
    }
    if (url.pathname.startsWith("/api/package-assets/") && req.method === "GET") {
      const rel = decodeRelativePath(url.pathname.slice("/api/package-assets/".length));
      if (rel === null) {
        sendJson(res, 400, { error: "invalid_path" });
        return;
      }
      await serveContainedFile(res, join(ROOT, "assets"), rel);
      return;
    }
    if (url.pathname.startsWith("/api/")) {
      sendJson(res, 404, { error: "not_found" });
      return;
    }
    if (vite) {
      vite.middlewares(req, res);
      return;
    }
    const requested = url.pathname === "/" ? "index.html" : url.pathname;
    await serveContainedFile(res, DIST, requested, { fallback: "index.html" });
  } catch (error) {
    console.error(error);
    if (!res.headersSent) sendJson(res, 500, { error: "internal_error" });
    else res.end();
  }
});

server.listen(PORT, HOST, async () => {
  console.log(`App running at http://${HOST}:${PORT}`);
  if (!DEV && !existsSync(join(DIST, "index.html"))) {
    console.log("No UI build found. Run `npm run build` first, or `npm run dev`.");
  }
  const example = join(ROOT, ".env.example");
  if (existsSync(example)) {
    const names = (await readFile(example, "utf8"))
      .split("\n")
      .map((line) => line.trim())
      .filter((line) => /^[A-Z0-9_]+=/.test(line))
      .map((line) => line.split("=")[0]);
    const missing = names.filter((name) => !process.env[name]);
    if (missing.length > 0) {
      console.log(`Not set (see .env.example): ${missing.join(", ")}`);
    }
  }
});
