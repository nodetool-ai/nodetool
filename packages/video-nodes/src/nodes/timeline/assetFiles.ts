/**
 * Local files for the assets a timeline render reads.
 *
 * A clip's `currentAssetId` is an asset id, but it can also be a URI: a shipped
 * example references its stills as `package://<pkg>/<path>`, which resolves
 * for every user without a per-user asset row. The file written for it is
 * named by a hash of the reference, never the reference itself — a URI's
 * slashes would name directories that do not exist in the work dir.
 */
import { createHash } from "node:crypto";
import path from "node:path";
import {
  createLocalWorkspace,
  type ProcessingContext,
  type Workspace
} from "@nodetool-ai/runtime";

type AssetContext = Pick<ProcessingContext, "localPath" | "resolveAssetBytes">;

/** A file name for an asset reference: a hash, plus the reference's extension. */
export function assetFileName(assetId: string): string {
  const hash = createHash("sha256").update(assetId).digest("hex").slice(0, 24);
  const ext = /\.([a-z0-9]{1,5})$/i.exec(assetId.split(/[?#]/)[0] ?? "")?.[1];
  return ext ? `asset_${hash}.${ext.toLowerCase()}` : `asset_${hash}`;
}

/**
 * Resolve each asset once to a local file. A file the asset store already
 * keeps on this host is used in place, so a large source is never read into
 * memory; anything else is written into the scratch workspace or `workDir`.
 */
export class AssetFiles {
  private readonly files = new Map<string, Promise<string | null>>();
  private readonly workspace: Workspace;
  private readonly workDir: string | null;

  constructor(
    workDirOrWorkspace: string | Workspace,
    private readonly context: AssetContext,
    private readonly subDir?: string
  ) {
    if (typeof workDirOrWorkspace === "string") {
      this.workDir = workDirOrWorkspace;
      this.workspace = createLocalWorkspace(workDirOrWorkspace);
    } else {
      this.workDir = null;
      this.workspace = workDirOrWorkspace;
    }
  }

  path(assetId: string): Promise<string | null> {
    let pending = this.files.get(assetId);
    if (!pending) {
      pending = this.write(assetId);
      this.files.set(assetId, pending);
    }
    return pending;
  }

  private async write(assetId: string): Promise<string | null> {
    const local = await this.context.localPath(assetId);
    if (local) return local;
    const { bytes } = await this.context.resolveAssetBytes(assetId);
    if (!bytes) return null;
    const name = assetFileName(assetId);
    const key = this.subDir ? `${this.subDir}/${name}` : name;
    await this.workspace.write(key, bytes);
    if (this.workDir !== null) {
      return path.join(this.workDir, name);
    }
    return this.workspace.materialize(key);
  }
}
