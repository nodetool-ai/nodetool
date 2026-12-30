/**
 * CollectionBody — bespoke body for `nodetool.control.Collection`.
 *
 * A curation tray: drop media in (from the asset panel, the OS / other apps,
 * or generation-history tiles), see it as a persistent grid, and stream each
 * item downstream. The collection is homogeneous — the first item locks the
 * type and mismatched drops are rejected.
 *
 * Items are stored on the `items` property as `{ type, uri, asset_id }` records
 * (the same value shape that flows over `output_update`), so they round-trip in
 * the saved graph and resolve on reload via their durable `asset_id`.
 */
import React, { memo, useCallback, useEffect, useMemo } from "react";
import { useTranslation } from "react-i18next";
import { shallow } from "zustand/shallow";
import { CollectionsBookmarkRoundedIcon, CloseOutlinedIcon, ClearAllRoundedIcon } from "@nodetool-ai/ui/icons";

import {
  FlexColumn,
  FlexRow,
  ToolbarIconButton
} from "../../ui_primitives";
import { NodeOutputs } from "../../node/NodeOutputs";
import NodeProgress from "../../node/NodeProgress";

import { useBespokePropertyWriter } from "../../../hooks/nodes/useBespokePropertyWriter";
import { useNodeStoreRef, useNodes } from "../../../contexts/NodeContext";
import { useAssetUpload } from "../../../serverState/useAssetUpload";
import { useResolvedMediaUri } from "../../../hooks/useResolvedMediaUri";
import { useAssetStore } from "../../../stores/AssetStore";
import { useNotificationStore } from "../../../stores/NotificationStore";
import { useDropZone } from "../../../lib/dragdrop/useDropZone";
import type { Asset } from "../../../stores/ApiTypes";
import {
  appendItems,
  assetToItem,
  collectionElementType,
  collectionType,
  readItems,
  type CollectionItem
} from "../../../utils/collectionItems";
import { COLLECTION_NODE_TYPE } from "../../../constants/nodeTypes";
import type { BespokeBodyProps } from "./bespokeRegistry";
import "./CollectionBody.css";

export { COLLECTION_NODE_TYPE };

const Thumb: React.FC<{ item: CollectionItem }> = ({ item }) => {
  const resolvedUri = useResolvedMediaUri(item);
  const alt = item.name ?? item.type;
  if (item.type === "image" && resolvedUri) {
    return <img src={resolvedUri} alt={alt} draggable={false} />;
  }
  if (item.type === "video" && resolvedUri) {
    return (
      <video
        src={`${resolvedUri}#t=0.1`}
        preload="metadata"
        muted
        playsInline
        draggable={false}
        aria-label={alt}
      />
    );
  }
  return <div className="col-fallback">{item.name ?? item.type}</div>;
};

const CollectionBodyInner: React.FC<BespokeBodyProps> = ({
  id,
  nodeType,
  nodeMetadata,
  data,
  workflowId,
  status,
  isOutputNode
}) => {
  const { t } = useTranslation();
  const isRunning = status === "running";

  const storeRef = useNodeStoreRef();
  const { setProperty } = useBespokePropertyWriter({ nodeId: id, nodeType });
  const uploadAsset = useAssetUpload((s) => s.uploadAsset);
  const addNotification = useNotificationStore((s) => s.addNotification);

  const items = useMemo(
    () => readItems(data.properties?.items),
    [data.properties?.items]
  );
  const lockedType = collectionType(items);

  // Narrow the `output` handle to the collection's media type (image/video/
  // audio) so its color, tooltip, and connection validation reflect what it
  // emits. Persisted on `dynamic_outputs.output` and read back by the
  // output-type-inference registry (same mechanism as Get Variable).
  const updateNodeData = useNodes((s) => s.updateNodeData, shallow);
  useEffect(() => {
    const desired = collectionElementType(items);
    const current = data.dynamic_outputs?.output;
    if (desired) {
      if (current?.type === desired.type) return;
      updateNodeData(id, {
        dynamic_outputs: { ...(data.dynamic_outputs ?? {}), output: desired }
      });
    } else {
      if (!current) return;
      const next = { ...(data.dynamic_outputs ?? {}) };
      delete next.output;
      updateNodeData(id, { dynamic_outputs: next });
    }
  }, [id, items, data.dynamic_outputs, updateNodeData]);

  /** Read the freshest items from the store (async drops can race the prop). */
  const currentItems = useCallback((): CollectionItem[] => {
    const node = storeRef.getState().findNode(id);
    return readItems(node?.data?.properties?.items);
  }, [id, storeRef]);

  const addItems = useCallback(
    (incoming: CollectionItem[]) => {
      const result = appendItems(currentItems(), incoming);
      if (result.ok) {
        setProperty("items", result.items);
        return;
      }
      if (result.reason === "type-mismatch") {
        addNotification({
          type: "warning",
          content: `Collection only accepts "${result.expected}" items.`,
          dedupeKey: `collection-type-${id}`
        });
      }
    },
    [addNotification, currentItems, id, setProperty]
  );

  const removeAt = useCallback(
    (index: number) => {
      const next = currentItems().filter((_, i) => i !== index);
      setProperty("items", next);
    },
    [currentItems, setProperty]
  );

  const clear = useCallback(() => setProperty("items", []), [setProperty]);

  const handleAsset = useCallback(
    (asset: Asset) => {
      const item = assetToItem(asset);
      if (item) addItems([item]);
    },
    [addItems]
  );

  const dropProps = useDropZone({
    accepts: ["asset", "assets-multiple", "file"],
    activeClassName: "drag-over",
    onDrop: async (dragData) => {
      if (dragData.type === "asset") {
        handleAsset(dragData.payload);
        return;
      }
      if (dragData.type === "assets-multiple") {
        const ids = dragData.payload;
        const get = useAssetStore.getState().get;
        const assets = await Promise.all(
          ids.map((assetId) => get(assetId).catch(() => undefined))
        );
        const collected = assets
          .filter((a): a is Asset => Boolean(a))
          .map(assetToItem)
          .filter((i): i is CollectionItem => Boolean(i));
        if (collected.length > 0) addItems(collected);
        return;
      }
      if (dragData.type === "file") {
        uploadAsset({
          file: dragData.payload,
          workflow_id: workflowId,
          source: "file",
          onCompleted: handleAsset
        });
      }
    }
  });

  return (
    <div className={`nt-collection-body nodrag ${dropProps.className ?? ""}`}>
      <div className="col-header">
        <CollectionsBookmarkRoundedIcon
          size="xs"
        />
        <span>
          {items.length === 0
            ? t("i18n-next46.collection.collection")
            : t("i18n-next46.collection.items", { count: items.length })}
        </span>
        {lockedType ? <span className="col-type">{lockedType}</span> : null}
        <span className="spacer" />
        {items.length > 0 ? (
          <ToolbarIconButton
            ariaLabel={t("i18n-next46.collection.clear")}
            tooltip={t("i18n-next46.collection.clear")}
            onClick={clear}
          >
            <ClearAllRoundedIcon fontSize="inherit" />
          </ToolbarIconButton>
        ) : null}
      </div>

      <div
        className="col-grid nowheel"
        onDragEnter={dropProps.onDragEnter}
        onDragOver={dropProps.onDragOver}
        onDragLeave={dropProps.onDragLeave}
        onDrop={dropProps.onDrop}
        data-dropzone={dropProps["data-dropzone"]}
      >
        {items.length === 0 ? (
          <div className="col-empty">
            <span>{t("i18n-next46.collection.dropAssets")}</span>
            <span>{t("i18n-next46.collection.dropAssetsHint")}</span>
          </div>
        ) : (
          items.map((item, i) => (
            <div
              className="col-tile"
              key={item.asset_id ?? item.uri ?? `${item.type}-${i}`}
            >
              <Thumb item={item} />
              <span className="col-index">{i + 1}</span>
              <span className="col-remove">
                <ToolbarIconButton
                  ariaLabel={t("i18n-next46.collection.removeItem", { index: i + 1 })}
                  tooltip={t("i18n-next46.collection.remove")}
                  onClick={() => removeAt(i)}
                >
                  <CloseOutlinedIcon fontSize="inherit" />
                </ToolbarIconButton>
              </span>
            </div>
          ))
        )}
      </div>

      {!isOutputNode && (
        <FlexColumn gap={0}>
          <NodeOutputs id={id} outputs={nodeMetadata.outputs} />
        </FlexColumn>
      )}
      {isRunning && (
        <FlexRow>
          <NodeProgress id={id} workflowId={workflowId} />
        </FlexRow>
      )}
    </div>
  );
};

export default memo(CollectionBodyInner);
