/**
 * ContentCardBody
 *
 * Content-forward node body for nodes whose metadata declares
 * `body: "content_card"` (image / video / text / etc. generators and "thin"
 * image-edit nodes). See `isContentCardNode` in `contentCardRegistry`.
 * Three regions:
 *
 *   1. Header           — already rendered by `NodeHeader` in `BaseNode`
 *   2. Preview area     — variant dispatch by primary-output type
 *   3. Footer strip     — optional `DynamicInputButton` (RunModelButton
 *                         removed — single-node run lives in the existing
 *                         node toolbar)
 *
 * Inline fields are rendered below the preview via the existing
 * `NodeInputs` infrastructure. Input fields render as handle-only ports on
 * the left edge via `HandleColumn`. Everything else stays in the Inspector.
 */

import React, { memo, useCallback, useMemo } from "react";
import { useTranslation } from "react-i18next";
import { ImageIcon, MovieIcon, AudiotrackIcon, TextFieldsIcon, ViewInArIcon, LayersIcon, DownloadIcon, AddOutlinedIcon as AddIcon } from "@nodetool-ai/ui/icons";
import {
  CheckerDropzone,
  DynamicInputButton,
  FlexColumn,
  ToolbarIconButton,
  VideoPlayer
} from "../ui_primitives";
import { NodeInputs } from "../node/NodeInputs";
import AddDynamicOutputButton from "../node/AddDynamicOutputButton";
import HandleColumn, { handleColumnHeight } from "../node/HandleColumn";
import NodeModelChips from "../node/NodeModelChips";
import KeyframeTimingStrip from "../node/KeyframeTimingStrip";
import ImageView from "../node/ImageView";
import ImageRefPreview from "../node/ImageRefPreview";
import OutputRenderer from "../node/OutputRenderer";
import { NodeOutputs } from "../node/NodeOutputs";
import NodeProgress from "../node/NodeProgress";
import { getMimeTypeFromUri } from "../node/output";
import { useMediaSrc } from "../../hooks/nodes/useMediaSrc";
import { TextRenderer } from "../node/output/TextRenderer";
import AudioPlayer from "../audio/AudioPlayer";
import { getAudioMimeType } from "../../utils/audioFormat";
import { useMediaOverlay } from "../node/MediaOverlayContext";
import { useAssetStore } from "../../stores/AssetStore";
import { useNotificationStore } from "../../stores/NotificationStore";
import { createAssetFile } from "../../utils/createAssetFile";
import { downloadPreviewAssets } from "../../utils/downloadPreviewAssets";

import type { NodeMetadata } from "../../stores/ApiTypes";
import { RAW_RGBA_MIME } from "@nodetool-ai/protocol";
import type { NodeData } from "../../stores/NodeData";
import { useNodeResultValue } from "../../hooks/nodes/useNodeExecState";
import {
  assetsToPreviewValue,
  useNodeResultHistory
} from "../../hooks/nodes/useNodeResultHistory";
import { useNodes } from "../../contexts/NodeContext";
import { useConnectedEdgesSelector } from "../../hooks/nodes/useConnectedEdges";

import {
  getContentCardVariant,
  getDynamicInputLabel,
  getPrimaryOutput,
  type ContentCardVariant
} from "./contentCardRegistry";
import {
  resolveExposedInputNames,
  resolveInlineFieldNames
} from "../../utils/exposedInputs";
import ExposedLabeledInputs from "../node/ExposedLabeledInputs";
import NodeHistoryViewer from "../node/NodeHistoryViewer";
import { extractTextValue } from "../../utils/extractTextValue";
import {
  isArray,
  isNumber,
  isObjectLike,
  isString
} from "../../utils/typePredicates";
import { resolveInlineMediaSource } from "../../utils/resolveMediaUri";
import type { ResolvedMediaUrl } from "../../utils/resolveMediaUri";
import "./ContentCardBody.css";

export interface ContentCardBodyProps {
  id: string;
  nodeType: string;
  nodeMetadata: NodeMetadata;
  data: NodeData;
  workflowId: string;
  status?: string;
  isOutputNode: boolean;
}

const EMPTY_PROPERTIES: NonNullable<NodeMetadata["properties"]> = [];

/**
 * Resolve the value(s) to render in the preview area from the cached
 * result. The card surfaces every generation from the latest execution —
 * for `num_images=N` style nodes that means N tiles in the grid.
 *
 * Inputs may be:
 *   - A primitive / asset-ref directly,
 *   - A `{ [outputName]: value }` record for multi/single-output nodes, or
 *   - An array of either of the above accumulated from `output_update`s.
 */
const isRecord = (value: unknown): value is Record<string, unknown> =>
  value !== null && typeof value === "object" && !Array.isArray(value);

const extractPrimaryValue = (
  result: unknown,
  primaryOutputName: string | undefined
): unknown => {
  if (
    isRecord(result) &&
    primaryOutputName &&
    primaryOutputName in result
  ) {
    return result[primaryOutputName];
  }
  return result;
};

const resolvePreviewValue = (
  result: unknown,
  primaryOutputName: string | undefined
): unknown => {
  if (!isArray(result)) {
    return extractPrimaryValue(result, primaryOutputName);
  }

  // Streamed outputs accumulate into an array; unwrap any record-shaped
  // items (`{ output: ... }`) and flatten one level so a `num_images=N`
  // run renders as N tiles, not one.
  const values = result
    .flatMap((item) => {
      const value = extractPrimaryValue(item, primaryOutputName);
      return isArray(value) ? value : [value];
    })
    .filter((value) => value !== undefined && value !== null);

  if (values.length === 0) return undefined;
  return values.length === 1 ? values[0] : values;
};

type ImagePreviewSource = ResolvedMediaUrl | "" | Uint8Array;

const isNumberArray = (value: unknown[]): value is number[] =>
  value.length > 0 && value.every((item) => isNumber(item));

const imageSourceFromValue = (value: unknown): ImagePreviewSource | undefined => {
  if (isString(value)) {
    // A stored `asset://` locator resolves to nothing here on purpose: the
    // caller falls through to `OutputRenderer`, which does the asset lookup.
    return resolveInlineMediaSource(value);
  }
  if (value instanceof Uint8Array) {
    return value;
  }
  if (isArray(value)) {
    return isNumberArray(value) ? new Uint8Array(value) : undefined;
  }
  if (!isRecord(value)) {
    return undefined;
  }
  // Raw-RGBA buffers aren't encoded images — returning the bytes here would feed
  // them to <img>. Defer to OutputRenderer, which paints them onto a <canvas>.
  if (value.mimeType === RAW_RGBA_MIME) {
    return undefined;
  }

  if (isString(value.uri) && value.uri) {
    return resolveInlineMediaSource(value.uri);
  }
  if (isString(value.url) && value.url) {
    return resolveInlineMediaSource(value.url);
  }

  const data = value.data;
  if (isString(data)) {
    return resolveInlineMediaSource(data);
  }
  if (data instanceof Uint8Array) {
    return data;
  }
  if (isArray(data) && isNumberArray(data)) {
    return new Uint8Array(data);
  }
  return undefined;
};

/**
 * A stored image that only the asset record can resolve: an `asset://` uri, or
 * a ref with an `asset_id` and no inline bytes.
 */
const isAssetImageLocator = (value: unknown): boolean => {
  if (isString(value)) {
    return value.startsWith("asset://");
  }
  if (!isRecord(value) || value.mimeType === RAW_RGBA_MIME) {
    return false;
  }
  if (isString(value.uri) && value.uri) {
    return value.uri.startsWith("asset://");
  }
  return (
    value.data === undefined &&
    isString(value.asset_id) &&
    value.asset_id !== ""
  );
};

const extractImagePreviewValues = (value: unknown): unknown[] => {
  if (isArray(value)) {
    if (isNumberArray(value)) {
      return [value];
    }
    return value.flatMap((item) => extractImagePreviewValues(item));
  }
  if (isRecord(value)) {
    if (value.output !== undefined) {
      return extractImagePreviewValues(value.output);
    }
    if (isArray(value.data) && !isNumberArray(value.data)) {
      return value.data.flatMap((item) => extractImagePreviewValues(item));
    }
  }
  return imageSourceFromValue(value) || isAssetImageLocator(value)
    ? [value]
    : [];
};

const SingleImagePreview: React.FC<{ value: unknown }> = memo(
  function SingleImagePreview({ value }) {
    const source = imageSourceFromValue(value);
    if (source) {
      return <ImageView source={source} />;
    }
    // A card a few hundred pixels wide paints the 512px thumbnail; copy,
    // download and the viewer still use the original.
    if (isAssetImageLocator(value)) {
      return <ImageRefPreview value={value} preferThumbnail />;
    }
    return <OutputRenderer value={value} showTextActions={false} />;
  }
);

const ImagePreview: React.FC<{ value: unknown }> = ({ value }) => {
  const images = extractImagePreviewValues(value);
  if (images.length > 1) {
    return (
      <div className="image-grid-preview nodrag nopan">
        {images.map((item, index) => (
          <div className="image-grid-tile" key={`image-${index}`}>
            <SingleImagePreview value={item} />
          </div>
        ))}
      </div>
    );
  }
  if (images.length === 1) {
    return <SingleImagePreview value={images[0]} />;
  }
  return <OutputRenderer value={value} showTextActions={false} />;
};

const VideoPreview: React.FC<{ value: unknown; nodeId: string }> = ({
  value,
  nodeId
}) => {
  const { t } = useTranslation();
  const src = useMediaSrc(value, "video");
  // Inside NodeHistoryViewer the unified overlay already owns download — only
  // add our actions on the direct (non-gallery) path, where the video isn't
  // auto-saved and there's nothing to download/save it with otherwise.
  const { suppressed } = useMediaOverlay();
  const createAsset = useAssetStore((s) => s.createAsset);
  const addNotification = useNotificationStore((s) => s.addNotification);

  const handleDownload = useCallback(async () => {
    try {
      await downloadPreviewAssets({
        nodeId,
        previewValue: value,
        rawResult: value
      });
    } catch (error) {
      console.error("VideoPreview: download failed", error);
      addNotification({
        type: "error",
        content: t("i18n-next64.contentCard.videoPreview.downloadFailed")
      });
    }
  }, [nodeId, value, addNotification, t]);

  const handleAddToAssets = useCallback(async () => {
    try {
      const assetFiles = await createAssetFile(
        value as Parameters<typeof createAssetFile>[0],
        nodeId
      );
      await Promise.all(assetFiles.map(({ file }) => createAsset(file)));
      addNotification({
        type: "success",
        content: t("i18n-next64.contentCard.videoPreview.filesAddedToAssets", {
          count: assetFiles.length
        })
      });
    } catch (error) {
      console.error("VideoPreview: add to assets failed", error);
      addNotification({
        type: "error",
        content: t("i18n-next64.contentCard.videoPreview.addFailed")
      });
    }
  }, [value, nodeId, createAsset, addNotification, t]);

  if (!src) {
    return <OutputRenderer value={value} showTextActions={false} />;
  }
  // nodrag/nopan keep ReactFlow from hijacking click-to-play and seek drag.
  return (
    <div className="video-preview nodrag nopan">
      <VideoPlayer src={src} label={t("i18n-next64.contentCard.videoPreview.outputLabel")} />
      {!suppressed && (
        <div className="video-preview-actions">
          <ToolbarIconButton
            title={t("i18n-next64.contentCard.videoPreview.download")}
            size="small"
            onClick={handleDownload}
            aria-label={t("i18n-next64.contentCard.videoPreview.downloadVideo")}
          >
            <DownloadIcon />
          </ToolbarIconButton>
          <ToolbarIconButton
            title={t("i18n-next64.contentCard.videoPreview.saveToAssets")}
            size="small"
            onClick={handleAddToAssets}
            aria-label={t("i18n-next64.contentCard.videoPreview.saveVideoToAssets")}
          >
            <AddIcon />
          </ToolbarIconButton>
        </div>
      )}
    </div>
  );
};

const AudioPreview: React.FC<{ value: unknown }> = ({ value }) => {
  const v =
    value && isObjectLike(value)
      ? (value as Record<string, unknown>)
      : null;
  const inlineFormat = (v?.metadata as { format?: string } | undefined)?.format;
  const mimeType =
    getMimeTypeFromUri(isString(v?.uri) ? v.uri : "") ||
    getAudioMimeType(inlineFormat) ||
    "audio/mp3";
  // Pass mimeType so the in-memory blob is tagged for WaveSurfer to decode.
  const src = useMediaSrc(value, "audio", mimeType);
  if (!src) {
    return <OutputRenderer value={value} showTextActions={false} />;
  }
  // Wrap so ReactFlow doesn't pan the canvas when interacting with controls.
  return (
    <div className="audio-preview nodrag nopan">
      <AudioPlayer
        source={src}
        mimeType={mimeType}
        height={80}
        waveformHeight={80}
      />
    </div>
  );
};

const TextPreview: React.FC<{ value: unknown }> = ({ value }) => {
  const { t } = useTranslation();
  // Same TextRenderer PreviewNode uses. `.text-preview` CSS pins
  // fontSizeSmaller so the card matches the output node preview.
  const text = extractTextValue(value);
  // A run that produced an empty string would otherwise leave a blank band
  // under the header that reads as broken layout.
  if (text.trim() === "") {
    return (
      <CheckerDropzone
        message={t("i18n-next64.contentCard.emptyResult")}
        icon={<TextFieldsIcon />}
      />
    );
  }
  return (
    <div
      className="text-preview nodrag nopan nowheel"
      aria-label={t("i18n-next64.contentCard.generatedText")}
    >
      <TextRenderer text={text} showActions={false} />
    </div>
  );
};

const Model3DPreview: React.FC<{ value: unknown }> = ({ value }) => {
  const { t } = useTranslation();
  // Static thumbnail only — no interactive viewer.
  const v =
    value && isObjectLike(value)
      ? (value as Record<string, unknown>)
      : null;
  const name =
    (isString(v?.name) && v.name) ||
    (isString(v?.uri) && v.uri.split("/").pop()) ||
    t("i18n-next64.contentCard.model3d");
  return (
    <div className="model-3d-thumb">
      <ViewInArIcon className="model-3d-icon" />
      <span className="model-3d-name" title={String(name)}>
        {String(name)}
      </span>
    </div>
  );
};

const PreviewArea: React.FC<{
  variant: ContentCardVariant;
  value: unknown;
  nodeId: string;
}> = ({ variant, value, nodeId }) => {
  const { t } = useTranslation();
  // Empty state — variant-specific empty surface.
  if (value === undefined || value === null) {
    if (variant === "image_mask") {
      return (
        <div className="mask-empty">
          <LayersIcon className="mask-icon" />
          <span>{t("i18n-next64.contentCard.noMaskYet")}</span>
        </div>
      );
    }
    const empty = {
      image: { message: t("i18n-next64.contentCard.empty.image"), icon: <ImageIcon /> },
      video: { message: t("i18n-next64.contentCard.empty.video"), icon: <MovieIcon /> },
      text: { message: t("i18n-next64.contentCard.empty.text"), icon: <TextFieldsIcon /> },
      audio: { message: t("i18n-next64.contentCard.empty.audio"), icon: <AudiotrackIcon /> },
      model_3d: { message: t("i18n-next64.contentCard.empty.model3d"), icon: <ViewInArIcon /> },
      generic: { message: t("i18n-next64.contentCard.empty.generic"), icon: undefined }
    } satisfies Record<
      Exclude<ContentCardVariant, "image_mask">,
      { message: string; icon: React.ReactNode }
    >;
    const { message, icon } = empty[variant];
    return <CheckerDropzone message={message} icon={icon} />;
  }

  switch (variant) {
    case "image":
      return <ImagePreview value={value} />;
    case "image_mask":
      // Render the alpha image against a checker so transparency reads clearly.
      return (
        <div className="mask-on-checker">
          <ImagePreview value={value} />
        </div>
      );
    case "video":
      return <VideoPreview value={value} nodeId={nodeId} />;
    case "audio":
      return <AudioPreview value={value} />;
    case "text":
      return <TextPreview value={value} />;
    case "model_3d":
      return <Model3DPreview value={value} />;
    default:
      return <OutputRenderer value={value} showTextActions={false} />;
  }
};

const MEDIA_VARIANTS: ContentCardVariant[] = ["image", "image_mask", "video", "audio", "model_3d"];

const ContentCardBodyInner: React.FC<ContentCardBodyProps> = ({
  id,
  nodeType,
  nodeMetadata,
  data,
  workflowId,
  status,
  isOutputNode
}) => {
  const connectedEdgesSelector = useConnectedEdgesSelector(id);
  const connectedEdges = useNodes(connectedEdgesSelector);

  const primaryOutput = useMemo(
    () => getPrimaryOutput(nodeMetadata),
    [nodeMetadata]
  );
  const variant = useMemo(
    () => getContentCardVariant(primaryOutput),
    [primaryOutput]
  );

  // Whether the user has explicitly resized the node (React Flow writes the
  // dragged height onto `node.height`; it is undefined while auto-sized). When
  // sized, the text preview drops its default height cap and fills the node.
  const isNodeSized = useNodes((s) => {
    const h = s.findNode(id)?.height;
    return h != null && h > 0;
  });

  const result = useNodeResultValue(workflowId, id);
  const { lastJobAssets } = useNodeResultHistory(workflowId, id);

  // Resolved live (in-memory) result for the primary output. NodeHistoryViewer
  // takes this as `liveResult` and shows it during a run; otherwise it shows
  // the indexed history asset.
  const liveResolvedResult = useMemo(() => {
    if (result === undefined) return undefined;
    return resolvePreviewValue(result, primaryOutput?.name);
  }, [result, primaryOutput?.name]);

  // Fallback for non-media variants (text/generic) where there's no history
  // navigator: show the latest job's saved assets when the in-memory result
  // is gone after a page reload.
  const fallbackPreviewValue = useMemo(() => {
    if (result !== undefined) return liveResolvedResult;
    return assetsToPreviewValue(lastJobAssets);
  }, [result, liveResolvedResult, lastJobAssets]);

  const isMediaVariant = MEDIA_VARIANTS.includes(variant);
  // Only nodes that persist their outputs have a gallery to browse. Media
  // generators / savers (`auto_save_asset`) and text nodes (persisted as
  // text/plain assets) get the history navigator. Pure transforms
  // (brightness/contrast, color grading, …) don't auto-save, so there's no
  // gallery — show their live output directly, without the nav/grid buttons.
  const hasGallery = !!nodeMetadata.auto_save_asset;
  const usesHistoryNavigator =
    (isMediaVariant && hasGallery) || variant === "text";

  const isDynamic = !!nodeMetadata.supports_dynamic_inputs;
  const supportsDynamicOutputs = !!nodeMetadata.supports_dynamic_outputs;
  // A declared slot whose value was never set is still an input to show.
  const hasDynamicProps =
    Object.keys(data.dynamic_properties ?? {}).length > 0 ||
    Object.keys(data.dynamic_inputs ?? {}).length > 0;

  // Two-pass field classification per field-classification.md:
  // 1. inlineFields: rendered as full editors in normal flow
  // 2. inputFields ∪ exposedInputs: rendered as handle-only on left edge
  // A node that declares neither list shows no fields, as in the generic body.
  const properties = nodeMetadata.properties ?? EMPTY_PROPERTIES;
  // Classification reads the three placement lists and nothing else. Keying it
  // on `data` rebuilt both sets on every property edit and streamed result.
  const { exposedInputs, exposedInputsLabeled, exposedInputsHidden } = data;
  const placement = useMemo(
    () => ({ exposedInputs, exposedInputsLabeled, exposedInputsHidden }),
    [exposedInputs, exposedInputsLabeled, exposedInputsHidden]
  );
  const inlineProps = useMemo(() => {
    const names = new Set(resolveInlineFieldNames(nodeMetadata, placement));
    return properties.filter((p) => names.has(p.name));
  }, [nodeMetadata, placement, properties]);
  // Handle column = metadata input_fields ∪ user-promoted exposedInputs.
  const handleProps = useMemo(() => {
    const names = new Set(resolveExposedInputNames(nodeMetadata, placement));
    return properties.filter((p) => names.has(p.name));
  }, [nodeMetadata, placement, properties]);

  // Only rendered when the node opts into `supports_dynamic_inputs`; delegates
  // to the same store flow as NodePropertyForm.
  const updateNodeData = useNodes((state) => state.updateNodeData);
  const handleAddDynamicInput = useCallback(() => {
    const existing = data.dynamic_properties ?? {};
    let i = 1;
    while (`input_${i}` in existing) {
      i += 1;
    }
    updateNodeData(id, {
      dynamic_properties: { ...existing, [`input_${i}`]: "" }
    });
  }, [data.dynamic_properties, id, updateNodeData]);

  const quickActionOutput = useMemo(
    () =>
      primaryOutput
        ? { name: primaryOutput.name, type: primaryOutput.type.type }
        : undefined,
    [primaryOutput]
  );

  const renderSingle = useCallback(
    (value: unknown) => (
      <PreviewArea variant={variant} value={value} nodeId={id} />
    ),
    [variant, id]
  );

  return (
    <div
      className="content-card-body node-drag-handle"
      data-content-card-variant={variant}
      data-node-sized={isNodeSized ? "true" : undefined}
      data-streaming={status === "running" ? "true" : undefined}
    >
      <div
        className="preview-area"
        style={{
          minHeight: `max(var(--nt-space-xxl), ${handleColumnHeight(handleProps.length)}px)`
        }}
      >
        {usesHistoryNavigator ? (
          <NodeHistoryViewer
            workflowId={workflowId}
            nodeId={id}
            liveResult={liveResolvedResult}
            renderSingle={renderSingle}
            output={quickActionOutput}
          />
        ) : (
          <PreviewArea
            variant={variant}
            value={fallbackPreviewValue}
            nodeId={id}
          />
        )}
        {/* Handle column lives inside the preview so its vertical extent
            is bounded by the preview — keeps `exposedInputs` handles from
            colliding with inline-field rows below. */}
        <HandleColumn id={id} properties={handleProps} connectedEdges={connectedEdges} />
      </div>

      <NodeModelChips
        id={id}
        nodeType={nodeType}
        nodeMetadata={nodeMetadata}
        data={data}
      />

      <KeyframeTimingStrip
        id={id}
        workflowId={workflowId}
        nodeMetadata={nodeMetadata}
        data={data}
      />

      {/* Inline fields: rendered as full editors in normal flow under preview.
          Labels are visible here (no display: none). Dynamic inputs are
          rendered separately below so they always appear — even when this
          node has no inline fields. */}
      {inlineProps.length > 0 && (
        <div className="inline-fields">
          <NodeInputs
            id={id}
            nodeMetadata={nodeMetadata}
            layout={nodeMetadata.layout}
            properties={inlineProps}
            nodeType={nodeType}
            data={data}
            editableDynamicInputs={false}
            showFields={true}
            showDynamicInputs={false}
          />
        </div>
      )}

      {/* Dynamic inputs: user-added inputs (the "+ Add another …" button).
          Rendered as full rows with a left handle, editable value, and
          rename/delete icons — independent of inline fields so concat /
          mixer / agent nodes (empty inlineFields) still get handles. */}
      {isDynamic && hasDynamicProps && (
        <div className="dynamic-inputs">
          <NodeInputs
            id={id}
            nodeMetadata={nodeMetadata}
            layout={nodeMetadata.layout}
            properties={EMPTY_PROPERTIES}
            nodeType={nodeType}
            data={data}
            editableDynamicInputs={true}
            showFields={true}
            defaultDynamicInputType={primaryOutput?.type}
          />
        </div>
      )}

      <ExposedLabeledInputs
        id={id}
        nodeMetadata={nodeMetadata}
        nodeType={nodeType}
        data={data}
        properties={properties}
      />

      {!isOutputNode && (
        <div className="outputs-row">
          <NodeOutputs
            id={id}
            outputs={nodeMetadata.outputs}
          />
        </div>
      )}

      {(isDynamic || supportsDynamicOutputs) && (
        <FlexColumn className="footer-strip" align="flex-start" gap={0.5}>
          {isDynamic && (
            <DynamicInputButton
              itemLabel={getDynamicInputLabel(nodeMetadata)}
              onAdd={handleAddDynamicInput}
            />
          )}
          {supportsDynamicOutputs && (
            <AddDynamicOutputButton
              id={id}
              nodeType={nodeMetadata.node_type}
              dynamicOutputs={data.dynamic_outputs ?? {}}
            />
          )}
        </FlexColumn>
      )}

      {status === "running" && <NodeProgress id={id} workflowId={workflowId} />}
    </div>
  );
};

export const ContentCardBody = memo(ContentCardBodyInner);
ContentCardBody.displayName = "ContentCardBody";

export default ContentCardBody;
