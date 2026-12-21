/**
 * Converts NodeTool drag payloads (assets, sketches, timelines, storyboards,
 * scripts, workflows, storyboard shots, chat media, and project files) into
 * live-linked canvas items.
 */

import type { StoreApi } from "zustand";

import type { CreativeCanvasState } from "./CreativeCanvasStore";
import { GRID_GAP, newId } from "./layout";
import type { CanvasItem, LinkedItem, LinkedResourceKind, StoryboardStripItem } from "./types";
import { deserializeDragData } from "../../lib/dragdrop/serialization";
import type { Asset } from "../../stores/ApiTypes";
import { useAssetStore } from "../../stores/AssetStore";
import { trpcClient } from "../../trpc/client";
import { assetOfFile, isDocumentFile } from "../workspaces/workspaceTreeActions";
import { isTextAsset } from "../../utils/assetLanguage";

const defaultSizeForAsset = (
  asset: Pick<Asset, "content_type" | "name">
): { width: number; height: number } => {
  const ct = asset.content_type ?? "";
  if (ct.startsWith("audio/")) {
    return { width: 320, height: 128 };
  }
  if (ct.startsWith("video/")) {
    return { width: 380, height: 220 };
  }
  if (ct.startsWith("image/")) {
    return { width: 320, height: 220 };
  }
  if (isTextAsset(asset)) {
    return { width: 340, height: 260 };
  }
  return { width: 320, height: 220 };
};

const linkedFromAsset = (
  asset: Pick<Asset, "id" | "name" | "content_type">,
  x: number,
  y: number,
  extra?: { projectId?: string; filePath?: string }
): LinkedItem => {
  const size = defaultSizeForAsset(asset);
  const kind: LinkedResourceKind = isTextAsset(asset) ? "document" : "asset";
  return {
    id: newId(),
    type: "linked",
    kind,
    refId: asset.id,
    title: asset.name,
    contentType: asset.content_type,
    x,
    y,
    width: size.width,
    height: size.height,
    projectId: extra?.projectId,
    filePath: extra?.filePath,
    createdBy: "user"
  };
};

const documentKindFromProjectDoc = (
  type: string
): LinkedResourceKind | null => {
  switch (type) {
    case "sketch":
    case "storyboard":
    case "timeline":
    case "script":
    case "workflow":
      return type;
    default:
      return null;
  }
};

const defaultSizeForKind = (kind: LinkedResourceKind): { width: number; height: number } => {
  switch (kind) {
    case "storyboard":
      return { width: 420, height: 260 };
    case "timeline":
      return { width: 440, height: 220 };
    case "sketch":
      return { width: 360, height: 260 };
    case "script":
    case "document":
      return { width: 340, height: 260 };
    case "workflow":
      return { width: 300, height: 160 };
    case "shot":
      return { width: 320, height: 200 };
    default:
      return { width: 320, height: 220 };
  }
};

/**
 * Inspect `dataTransfer` for a NodeTool drag payload and place linked item(s)
 * on the canvas at `at`. Returns true when handled.
 */
export const dropNodeToolPayload = async (
  store: StoreApi<CreativeCanvasState>,
  dataTransfer: DataTransfer,
  at: { x: number; y: number }
): Promise<boolean> => {
  const drag = deserializeDragData(dataTransfer);
  if (!drag) {
    return false;
  }

  const created: CanvasItem[] = [];
  let offsetX = 0;

  const pushItem = (item: CanvasItem): void => {
    created.push({ ...item, x: at.x + offsetX, y: at.y });
    offsetX += item.width + GRID_GAP;
  };

  switch (drag.type) {
    case "asset": {
      pushItem(linkedFromAsset(drag.payload, at.x, at.y));
      break;
    }
    case "assets-multiple": {
      const assets =
        drag.metadata?.assets ??
        (await Promise.all(
          drag.payload.map((id) => useAssetStore.getState().get(id))
        ));
      for (const asset of assets) {
        if (asset) {
          pushItem(linkedFromAsset(asset, at.x, at.y));
        }
      }
      break;
    }
    case "sketch": {
      const size = defaultSizeForKind("sketch");
      pushItem({
        id: newId(),
        type: "linked",
        kind: "sketch",
        refId: drag.payload.id,
        title: drag.payload.name,
        x: at.x,
        y: at.y,
        ...size,
        createdBy: "user"
      });
      break;
    }
    case "timeline": {
      const size = defaultSizeForKind("timeline");
      pushItem({
        id: newId(),
        type: "linked",
        kind: "timeline",
        refId: drag.payload.id,
        title: drag.payload.name,
        x: at.x,
        y: at.y,
        ...size,
        createdBy: "user"
      });
      break;
    }
    case "storyboard-shot": {
      const size = defaultSizeForKind("shot");
      pushItem({
        id: newId(),
        type: "linked",
        kind: "shot",
        refId: drag.payload.boardId,
        shotId: drag.payload.shotId,
        title: drag.payload.name,
        x: at.x,
        y: at.y,
        ...size,
        createdBy: "user"
      });
      break;
    }
    case "chat-media": {
      const block = drag.payload;
      const media =
        block.type === "image_url"
          ? block.image
          : block.type === "video"
            ? block.video
            : block.audio;
      const uri = media.uri ?? "";
      const match = /^asset:\/\/([0-9a-f]{32})/i.exec(uri);
      const assetId = media.asset_id ?? match?.[1];
      if (!assetId) {
        return false;
      }
      const contentType =
        block.type === "image_url"
          ? "image/png"
          : block.type === "video"
            ? "video/mp4"
            : "audio/mpeg";
      pushItem(
        linkedFromAsset(
          { id: assetId, name: block.type === "image_url" ? "Generated image" : block.type, content_type: contentType },
          at.x,
          at.y
        )
      );
      break;
    }
    case "project-file": {
      const { projectId, path } = drag.payload;
      if (isDocumentFile(path)) {
        const doc = await trpcClient.projects.documentByFile.query({
          id: projectId,
          path
        });
        const kind = doc ? documentKindFromProjectDoc(doc.type) : null;
        if (doc && kind === "storyboard") {
          const strip: StoryboardStripItem = {
            id: newId(),
            type: "storyboard-strip",
            storyboardId: doc.ref,
            x: at.x,
            y: at.y,
            width: 960,
            height: 420,
            createdBy: "user"
          };
          pushItem(strip);
          break;
        }
        if (doc && kind) {
          const size = defaultSizeForKind(kind);
          pushItem({
            id: newId(),
            type: "linked",
            kind,
            refId: doc.ref,
            title: doc.name,
            projectId,
            filePath: path,
            x: at.x,
            y: at.y,
            ...size,
            createdBy: "user"
          });
          break;
        }
      }
      const asset = await assetOfFile(projectId, path);
      if (asset) {
        pushItem(linkedFromAsset(asset, at.x, at.y, { projectId, filePath: path }));
      }
      break;
    }
    default:
      return false;
  }

  if (created.length > 0) {
    store.getState().addItems(created);
    store.getState().setSelection(created.map((item) => item.id));
    return true;
  }
  return false;
};
