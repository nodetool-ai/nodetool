/**
 * Single-writer & server-routing tests for `workflows import-bundle` (E-17).
 */
import { createHmac, randomBytes } from "node:crypto";
import { existsSync, mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { tryAcquireWriterLock, type WriterLockHandle } from "@nodetool-ai/config/writer-lock";
import { closeDb } from "@nodetool-ai/models";
import { packWorkflowBundle } from "@nodetool-ai/workflow-services";
import { createProgram } from "../src/index.js";

async function makeTestBundle(dir: string, name = "Bundled Flow"): Promise<string> {
  const { bytes } = await packWorkflowBundle({
    workflow: {
      name,
      description: "Bundle test",
      tags: ["test"],
      graph: { nodes: [], edges: [] },
      run_mode: "workflow"
    },
    resolveAsset: async () => null
  });
  const bundlePath = join(dir, "sample.nodetool");
  writeFileSync(bundlePath, bytes);
  return bundlePath;
}

describe("workflows import-bundle single-writer ownership (E-17)", () => {
  let tempDir: string | null = null;
  let server: Server | null = null;
  let heldLock: WriterLockHandle | null = null;
  const savedEnv: Record<string, string | undefined> = {};

  function setEnv(key: string, value: string | undefined): void {
    if (!(key in savedEnv)) savedEnv[key] = process.env[key];
    if (value === undefined) delete process.env[key];
    else process.env[key] = value;
  }

  afterEach(async () => {
    vi.restoreAllMocks();
    await closeDb().catch(() => undefined);
    if (heldLock) {
      await heldLock.release().catch(() => undefined);
      heldLock = null;
    }
    if (server) {
      await new Promise<void>((res) => server!.close(() => res()));
      server = null;
    }
    for (const [k, v] of Object.entries(savedEnv)) {
      if (v === undefined) delete process.env[k];
      else process.env[k] = v;
      delete savedEnv[k];
    }
    if (tempDir) {
      rmSync(tempDir, { recursive: true, force: true });
      tempDir = null;
    }
  });

  it("routes import-bundle through the running local server API instead of opening SQLite directly", async () => {
    tempDir = realpathSync(mkdtempSync(join(tmpdir(), "cli-import-bundle-online-")));
    const dbDir = join(tempDir, "db");
    const assetsDir = join(tempDir, "assets");
    mkdirSync(dbDir, { recursive: true });
    mkdirSync(assetsDir, { recursive: true });
    const dbPath = join(dbDir, "nodetool.sqlite3");
    const bundlePath = await makeTestBundle(tempDir, "Via Server Flow");

    const secret = randomBytes(32).toString("hex");
    const createdInputs: unknown[] = [];

    server = createServer(async (req, res) => {
      const url = new URL(req.url ?? "/", "http://127.0.0.1");
      if (req.method === "GET" && url.pathname === "/ready") {
        const nonce = req.headers["x-nodetool-instance-nonce"];
        if (typeof nonce === "string") {
          const proof = createHmac("sha256", secret).update(nonce).digest("hex");
          res.setHeader("x-nodetool-instance-proof", proof);
        }
        res.writeHead(200, { "content-type": "application/json" });
        res.end(JSON.stringify({ status: "ok", db_path: dbPath }));
        return;
      }
      if (req.method === "POST" && url.pathname === "/trpc/workflows.create") {
        const chunks: Buffer[] = [];
        for await (const chunk of req) chunks.push(Buffer.from(chunk));
        const rawBody = JSON.parse(Buffer.concat(chunks).toString("utf8"));
        const body = url.searchParams.get("batch") === "1" ? rawBody["0"] : rawBody;
        createdInputs.push(body);
        const now = new Date().toISOString();
        const data = {
          id: "11111111111111111111111111111111",
          project_id: "default",
          name: body.name,
          tool_name: null,
          description: body.description ?? "",
          tags: body.tags ?? [],
          thumbnail: null,
          thumbnail_url: null,
          access: body.access ?? "private",
          graph: body.graph ?? { nodes: [], edges: [] },
          input_schema: null,
          output_schema: null,
          settings: body.settings ?? null,
          package_name: null,
          path: null,
          run_mode: body.run_mode ?? "workflow",
          workspace_id: null,
          required_providers: null,
          required_models: null,
          html_app: null,
          etag: null,
          created_at: now,
          updated_at: now
        };
        res.writeHead(200, { "content-type": "application/json" });
        res.end(
          JSON.stringify(
            url.searchParams.get("batch") === "1"
              ? [{ result: { data } }]
              : { result: { data } }
          )
        );
        return;
      }
      res.writeHead(404);
      res.end();
    });

    await new Promise<void>((res) => server!.listen(0, "127.0.0.1", () => res()));
    const { port } = server.address() as AddressInfo;
    const baseUrl = `http://127.0.0.1:${port}`;

    // Publish server.instance.json AND hold writer.lock just like the real server does
    writeFileSync(
      join(dbDir, "server.instance.json"),
      JSON.stringify({
        secret,
        schema_version: "20261209_000001",
        baseUrl,
        port,
        dbPath,
        instanceId: "server-test-1"
      }),
      { mode: 0o600 }
    );
    heldLock = await tryAcquireWriterLock(dbDir, "server-test-1");
    expect(heldLock).not.toBeNull();

    setEnv("DB_PATH", dbPath);
    setEnv("DATABASE_URL", undefined);
    setEnv("ASSET_FOLDER", assetsDir);
    setEnv("NODETOOL_WRITER_LOCK_TIMEOUT_MS", "300");

    const stdout: string[] = [];
    vi.spyOn(console, "log").mockImplementation((msg) => stdout.push(String(msg)));
    vi.spyOn(console, "error").mockImplementation(() => undefined);
    const exitSpy = vi.spyOn(process, "exit").mockImplementation(((code?: number) => {
      throw new Error(`process.exit(${code})`);
    }) as never);

    const program = await createProgram();
    await program.parseAsync([
      "node",
      "nodetool",
      "workflows",
      "import-bundle",
      bundlePath,
      "--json"
    ]);

    expect(exitSpy).not.toHaveBeenCalled();
    expect(createdInputs).toHaveLength(1);
    expect((createdInputs[0] as { name: string }).name).toBe("Via Server Flow");
    // Must NOT have opened or created SQLite directly when server owns the folder!
    expect(existsSync(dbPath)).toBe(false);
    const output = JSON.parse(stdout.join("\n")) as { id: string; name: string }[];
    expect(output[0]?.id).toBe("11111111111111111111111111111111");
  });

  it("refuses offline SQLite write while writer.lock is held, then succeeds under writer.lock once released", async () => {
    tempDir = realpathSync(mkdtempSync(join(tmpdir(), "cli-import-bundle-offline-")));
    const dbDir = join(tempDir, "db");
    const assetsDir = join(tempDir, "assets");
    mkdirSync(dbDir, { recursive: true });
    mkdirSync(assetsDir, { recursive: true });
    const dbPath = join(dbDir, "nodetool.sqlite3");
    const bundlePath = await makeTestBundle(tempDir, "Offline Flow");

    // Hold writer.lock externally (simulating an offline native writer)
    heldLock = await tryAcquireWriterLock(dbDir, "native-offline-1");
    expect(heldLock).not.toBeNull();

    setEnv("DB_PATH", dbPath);
    setEnv("DATABASE_URL", undefined);
    setEnv("ASSET_FOLDER", assetsDir);
    setEnv("NODETOOL_WRITER_LOCK_TIMEOUT_MS", "250");

    const stdout: string[] = [];
    vi.spyOn(console, "log").mockImplementation((msg) => stdout.push(String(msg)));
    vi.spyOn(console, "error").mockImplementation(() => undefined);
    vi.spyOn(process, "exit").mockImplementation(((code?: number) => {
      throw new Error(`process.exit(${code})`);
    }) as never);

    const program1 = await createProgram();
    await expect(
      program1.parseAsync([
        "node",
        "nodetool",
        "workflows",
        "import-bundle",
        bundlePath,
        "--json"
      ])
    ).rejects.toThrow(/process\.exit\(1\)/);
    expect(existsSync(dbPath)).toBe(false);

    // Release writer.lock -> offline import-bundle acquires writer.lock, writes, closes SQLite, and releases writer.lock
    await heldLock!.release();
    heldLock = null;
    stdout.length = 0;

    const program2 = await createProgram();
    await program2.parseAsync([
      "node",
      "nodetool",
      "workflows",
      "import-bundle",
      bundlePath,
      "--json"
    ]);
    expect(existsSync(dbPath)).toBe(true);
    const created = JSON.parse(stdout.join("\n")) as { id: string; name: string }[];
    expect(created).toHaveLength(1);
    expect(created[0]?.name).toBe("Offline Flow");

    // Verify writer.lock was cleanly released after import-bundle finished
    const afterLock = await tryAcquireWriterLock(dbDir, "after-check");
    expect(afterLock).not.toBeNull();
    await afterLock?.release();
  });
});
