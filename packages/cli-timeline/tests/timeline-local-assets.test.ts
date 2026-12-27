/**
 * Regression test for `localAssetResolver` in `timeline-render.ts`:
 * project-folder assets (`workspace_path`) and external assets (`external_path`)
 * must resolve in a fresh CLI process without pre-installed model interfaces.
 */
import { mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, describe, expect, it } from "vitest";

const dir = mkdtempSync(join(tmpdir(), "cli-timeline-local-assets-"));
process.env["NODETOOL_DAEMON"] = "0";
process.env["DB_PATH"] = join(dir, "nodetool.sqlite3");
process.env["ASSET_FOLDER"] = join(dir, "assets");
process.env["PROJECTS_DIR"] = join(dir, "projects");
process.env["NODETOOL_WORKSPACES_DIR"] = join(dir, "workspaces");

import { closeLocalDb, setupLocalDb } from "@nodetool-ai/cli-local/local-db";
import { Asset } from "@nodetool-ai/models";
import { setAssetFolderPathLookup } from "@nodetool-ai/storage";
import { resolveProjectWorkspace } from "@nodetool-ai/execution/service";
import { localAssetResolver } from "../src/commands/timeline-render.js";

const USER = "1";
const PNG = Uint8Array.from(
  Buffer.from(
    "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==",
    "base64"
  )
);

afterAll(async () => {
  await closeLocalDb().catch(() => undefined);
  rmSync(dir, { recursive: true, force: true });
});

describe("localAssetResolver", () => {
  it("resolves project-folder and external assets by installing local model interfaces", async () => {
    await setupLocalDb({ unlockSecrets: false });
    const folder = await resolveProjectWorkspace(null, USER);
    if (!folder.ok) {
      throw new Error(folder.reason);
    }
    await folder.workspace.write("Generated/project-still.png", PNG);
    const projectAsset = await Asset.create<Asset>({
      user_id: USER,
      project_id: folder.projectId,
      name: "project-still",
      content_type: "image/png",
      workspace_path: "Generated/project-still.png"
    });

    const externalFile = join(dir, "external-still.png");
    writeFileSync(externalFile, PNG);
    const info = statSync(externalFile);
    const externalAsset = await Asset.create<Asset>({
      user_id: USER,
      project_id: folder.projectId,
      name: "external-still",
      content_type: "image/png",
      external_path: externalFile,
      metadata: {
        external_size: info.size,
        external_mtime: Math.trunc(info.mtimeMs)
      }
    });

    // Simulate a fresh process before `localAssetResolver` runs.
    setAssetFolderPathLookup(null);

    const workDir = join(dir, "work");
    const resolveAsset = await localAssetResolver(workDir);

    const resolvedProjectPath = await resolveAsset(projectAsset.id);
    expect(resolvedProjectPath).toBeTruthy();
    expect(new Uint8Array(readFileSync(resolvedProjectPath!))).toEqual(PNG);

    const resolvedExternalPath = await resolveAsset(externalAsset.id);
    expect(resolvedExternalPath).toBe(externalFile);
    expect(new Uint8Array(readFileSync(resolvedExternalPath!))).toEqual(PNG);
  });
});
