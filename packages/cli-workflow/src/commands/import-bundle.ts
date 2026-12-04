import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { extname } from "node:path";
import { closeLocalDb } from "@nodetool-ai/cli-local/local-db";
import { getDefaultAssetsPath } from "@nodetool-ai/config";
import { Workflow } from "@nodetool-ai/models";
import { FileStorageAdapter } from "@nodetool-ai/storage";
import { importWorkflowBundle } from "@nodetool-ai/workflow-services";

export interface ImportBundleExecutionResult {
  readonly mode: "offline";
  readonly created: readonly Record<string, unknown>[];
  readonly importedCount: number;
  readonly missing: readonly string[];
  readonly checksumMismatches: readonly string[];
}

export async function runImportWorkflowBundle(
  bundleFile: string,
  setupDb: () => Promise<void>
): Promise<ImportBundleExecutionResult> {
  const storage = new FileStorageAdapter(getDefaultAssetsPath());
  const zip = new Uint8Array(readFileSync(bundleFile));

  // `setupDb()` acquires `<dirname(canonicalDbPath)>/writer.lock` immediately
  // (non-blocking) before migrating/opening SQLite, and `closeLocalDb()` closes
  // SQLite first then releases `writer.lock`. Call `setupDb()` before entering
  // the `try/finally` so a failed lock acquisition never closes an incumbent
  // in-process DB connection (A1-25).
  await setupDb();
  try {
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
    await closeLocalDb().catch(() => undefined);
  }
}
