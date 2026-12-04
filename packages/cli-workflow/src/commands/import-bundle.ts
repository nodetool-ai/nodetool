import { createHmac, randomBytes, randomUUID, timingSafeEqual } from "node:crypto";
import { readFileSync } from "node:fs";
import { extname, join } from "node:path";
import { getDefaultAssetsPath, getDefaultDbPath } from "@nodetool-ai/config";
import {
  acquireWriterLock,
  resolveCanonicalDbLocation
} from "@nodetool-ai/config/writer-lock";
import { Workflow, closeDb } from "@nodetool-ai/models";
import { FileStorageAdapter } from "@nodetool-ai/storage";
import { importWorkflowBundle } from "@nodetool-ai/workflow-services";
import { createApiClient } from "../api-client.js";

const SERVER_INSTANCE_FILE = "server.instance.json";
const INSTANCE_NONCE_HEADER = "x-nodetool-instance-nonce";
const INSTANCE_PROOF_HEADER = "x-nodetool-instance-proof";
const LOWER_HEX_64 = /^[0-9a-f]{64}$/;

interface VerifiedLocalServer {
  readonly baseUrl: string;
}

function isLoopbackBaseUrl(value: string): boolean {
  try {
    const parsed = new URL(value);
    if (parsed.protocol !== "http:" && parsed.protocol !== "https:") return false;
    return (
      parsed.hostname === "127.0.0.1" ||
      parsed.hostname === "localhost" ||
      parsed.hostname === "[::1]" ||
      parsed.hostname === "::1"
    );
  } catch {
    return false;
  }
}

function constantTimeHexEqual(a: string, b: string): boolean {
  const left = Buffer.from(a, "utf8");
  const right = Buffer.from(b, "utf8");
  return left.length === right.length && timingSafeEqual(left, right);
}

/**
 * Probe `<dbDir>/server.instance.json` and `GET /ready` to determine whether a
 * live local NodeTool server currently owns `canonicalDbPath`.
 */
async function probeOwningLocalServer(
  dbDir: string,
  canonicalDbPath: string
): Promise<VerifiedLocalServer | null> {
  let raw: string;
  try {
    raw = readFileSync(join(dbDir, SERVER_INSTANCE_FILE), "utf8");
  } catch {
    return null;
  }

  let parsed: Record<string, unknown>;
  try {
    const decoded: unknown = JSON.parse(raw);
    if (typeof decoded !== "object" || decoded === null || Array.isArray(decoded)) {
      return null;
    }
    parsed = decoded as Record<string, unknown>;
  } catch {
    return null;
  }

  const secret = typeof parsed["secret"] === "string" ? parsed["secret"] : "";
  if (!LOWER_HEX_64.test(secret)) return null;

  const rawBaseUrl =
    typeof parsed["baseUrl"] === "string"
      ? parsed["baseUrl"]
      : typeof parsed["port"] === "number" && Number.isInteger(parsed["port"]) && parsed["port"] > 0
        ? `http://127.0.0.1:${parsed["port"]}`
        : "";
  if (!rawBaseUrl || !isLoopbackBaseUrl(rawBaseUrl)) return null;

  const instanceDbPath = typeof parsed["dbPath"] === "string" ? parsed["dbPath"] : null;
  if (instanceDbPath && instanceDbPath !== canonicalDbPath) return null;

  const nonce = randomBytes(16).toString("hex");
  const expectedProof = createHmac("sha256", secret).update(nonce, "utf8").digest("hex");

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 1_500);
  try {
    const readyUrl = new URL("/ready", rawBaseUrl).toString();
    const res = await fetch(readyUrl, {
      method: "GET",
      headers: { [INSTANCE_NONCE_HEADER]: nonce },
      signal: controller.signal
    });
    if (!res.ok) return null;
    const actualProof = res.headers.get(INSTANCE_PROOF_HEADER)?.trim() ?? "";
    if (!actualProof || !constantTimeHexEqual(actualProof, expectedProof)) {
      return null;
    }
    const body = (await res.json().catch(() => null)) as Record<string, unknown> | null;
    if (body && typeof body["db_path"] === "string" && body["db_path"] !== canonicalDbPath) {
      return null;
    }
    return { baseUrl: rawBaseUrl };
  } catch {
    return null;
  } finally {
    clearTimeout(timer);
  }
}

function writerLockTimeoutMs(): number {
  const raw = Number.parseInt(process.env["NODETOOL_WRITER_LOCK_TIMEOUT_MS"] ?? "", 10);
  return Number.isFinite(raw) && raw >= 0 ? raw : 15_000;
}

export interface ImportBundleExecutionResult {
  readonly mode: "server" | "offline";
  readonly created: readonly Record<string, unknown>[];
  readonly importedCount: number;
  readonly missing: readonly string[];
  readonly checksumMismatches: readonly string[];
}

export async function runImportWorkflowBundle(
  bundleFile: string,
  setupDb: () => Promise<void>
): Promise<ImportBundleExecutionResult> {
  const rawDbPath = getDefaultDbPath();
  const isSpecialSqlite = rawDbPath === ":memory:" || rawDbPath.startsWith("file:");
  const location = isSpecialSqlite ? null : await resolveCanonicalDbLocation(rawDbPath);

  const owningServer = location
    ? await probeOwningLocalServer(location.dbDir, location.dbPath)
    : null;

  const storage = new FileStorageAdapter(getDefaultAssetsPath());
  const zip = new Uint8Array(readFileSync(bundleFile));

  if (owningServer) {
    const result = await importWorkflowBundle(zip, {
      storeAsset: async ({ bytes, fileName, contentType }) => {
        const id = randomUUID();
        const key = `${id}${extname(fileName)}`;
        await storage.store(key, bytes, contentType);
        return { uri: `asset://${key}`, assetId: id };
      }
    });

    const api = createApiClient(owningServer.baseUrl);
    const created: Record<string, unknown>[] = [];
    for (const wf of result.workflows) {
      const response = await api.workflows.create.mutate({
        name: wf.name,
        description: wf.description ?? "",
        tags: wf.tags ?? [],
        access: "private",
        graph: wf.graph,
        run_mode: wf.run_mode ?? "workflow",
        ...(wf.settings !== undefined ? { settings: wf.settings } : {})
      });
      created.push(response as unknown as Record<string, unknown>);
    }

    return {
      mode: "server",
      created,
      importedCount: result.imported.length,
      missing: result.missing,
      checksumMismatches: result.checksumMismatches
    };
  }

  // Offline path: hold `<dirname(canonicalDbPath)>/writer.lock` around SQLite open/writes.
  const writerLock = location
    ? await acquireWriterLock(location.dbDir, {
        instanceId: `cli-import-bundle:${process.pid}`,
        timeoutMs: writerLockTimeoutMs()
      })
    : null;

  try {
    await setupDb();
    const result = await importWorkflowBundle(zip, {
      storeAsset: async ({ bytes, fileName, contentType }) => {
        const id = randomUUID();
        const key = `${id}${extname(fileName)}`;
        await storage.store(key, bytes, contentType);
        return { uri: `asset://${key}`, assetId: id };
      }
    });

    const created: Record<string, unknown>[] = [];
    for (const wf of result.workflows) {
      const row = await Workflow.create({
        user_id: "1",
        name: wf.name,
        description: wf.description ?? "",
        tags: wf.tags ?? [],
        access: "private",
        graph: wf.graph,
        run_mode: wf.run_mode ?? "workflow",
        settings: wf.settings ?? null
      });
      created.push(row as unknown as Record<string, unknown>);
    }

    return {
      mode: "offline",
      created,
      importedCount: result.imported.length,
      missing: result.missing,
      checksumMismatches: result.checksumMismatches
    };
  } finally {
    // Close SQLite FIRST while writer.lock is still held, then release writer.lock.
    if (writerLock) {
      await closeDb().catch(() => undefined);
      await writerLock.release().catch(() => undefined);
    }
  }
}
