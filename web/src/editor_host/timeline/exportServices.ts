import type { TimelineServices } from "@nodetool-ai/timeline-editor/services";
import { noteCutExported } from "../../lib/analytics";
import { useAssetStore } from "../../stores/AssetStore";

/** Project attribution and the asset-to-sequence link belong to the web app. */
export const webExportServices = {
  onExport(destination) {
    noteCutExported("timeline", destination);
  },
  async saveExport(file, parentId, sequenceId, { projectId, signal }) {
    signal.throwIfAborted();
    const { createAsset, update } = useAssetStore.getState();
    const asset = await createAsset(
      file,
      undefined,
      parentId ?? undefined,
      undefined,
      "file",
      projectId
    );
    // AssetStore cannot interrupt an upload. Finish linking an asset that
    // reached the server even when the editor closed during the transfer.
    if (sequenceId) {
      await update({ id: asset.id, timeline_id: sequenceId });
    }
  }
} satisfies Pick<TimelineServices, "onExport" | "saveExport">;
