/**
 * PasteBody — bespoke body for `nodetool.image.Paste`.
 *
 * Preview on top with a faint outline showing the paste rectangle relative
 * to the base image (derived from base dimensions, paste dimensions, and
 * the Left/Top offset). Two image inputs on the left edge — `image` (base)
 * and `paste` (overlay). Left/Top integer inputs underneath.
 */

import React, { memo, useCallback, useMemo } from "react";
import { useTranslation } from "react-i18next";

import { SPACING, MediaLabel, FlexRow } from "../../ui_primitives";
import HandleColumn from "../../node/HandleColumn";
import ImagePreview from "./ImagePreview";
import { NodeOutputs } from "../../node/NodeOutputs";
import NodeProgress from "../../node/NodeProgress";
import NumberInput from "../../inputs/NumberInput";

import type { NodeMetadata } from "../../../stores/ApiTypes";
import type { NodeData } from "../../../stores/NodeData";
import { useLiveSliderWriter } from "../../../hooks/nodes/useLiveSliderWriter";
import {
  useNodeOutput,
  useUpstreamValue
} from "../../../hooks/nodes/useNodeIO";
import { asImageRef } from "../../../utils/imageRef";
import { PASTE_NODE_TYPE } from "../../../constants/nodeTypes";
import "./PasteBody.css";

interface PasteBodyProps {
  id: string;
  nodeType: string;
  nodeMetadata: NodeMetadata;
  data: NodeData;
  workflowId: string;
  status?: string;
  isOutputNode: boolean;
}

const PasteBodyInner: React.FC<PasteBodyProps> = ({
  id,
  nodeType,
  nodeMetadata,
  data,
  workflowId,
  status,
  isOutputNode
}) => {
  const { t } = useTranslation();
  const properties = nodeMetadata.properties ?? [];
  // Both image inputs share the left-edge handle column; preserve metadata
  // order so the visual stacking matches the property order.
  const imageHandles = useMemo(
    () =>
      properties.filter((p) => p.name === "image" || p.name === "paste"),
    [properties]
  );
  const leftProperty = useMemo(
    () => properties.find((p) => p.name === "left"),
    [properties]
  );
  const topProperty = useMemo(
    () => properties.find((p) => p.name === "top"),
    [properties]
  );

  const left = Math.max(0, Number(data.properties?.left ?? 0));
  const top = Math.max(0, Number(data.properties?.top ?? 0));

  const previewValue = useNodeOutput(workflowId, id);
  const baseValue = useUpstreamValue(
    workflowId,
    id,
    "image",
    data.properties?.image
  );
  const pasteValue = useUpstreamValue(
    workflowId,
    id,
    "paste",
    data.properties?.paste
  );

  const baseRef = useMemo(() => asImageRef(baseValue), [baseValue]);
  const pasteRef = useMemo(() => asImageRef(pasteValue), [pasteValue]);
  const previewRef = useMemo(() => asImageRef(previewValue), [previewValue]);

  // Overlay rectangle expressed as a percentage of the base image — only
  // drawn when both source dimensions are known. The base may have changed
  // since the last run, so we prefer the inputs' dimensions over the
  // output's.
  const overlayRect = useMemo(() => {
    const bw = baseRef?.width;
    const bh = baseRef?.height;
    const pw = pasteRef?.width;
    const ph = pasteRef?.height;
    if (!bw || !bh || !pw || !ph) return undefined;
    return {
      leftPct: Math.max(0, Math.min(100, (left / bw) * 100)),
      topPct: Math.max(0, Math.min(100, (top / bh) * 100)),
      widthPct: Math.max(0, Math.min(100, (pw / bw) * 100)),
      heightPct: Math.max(0, Math.min(100, (ph / bh) * 100))
    };
  }, [baseRef?.width, baseRef?.height, pasteRef?.width, pasteRef?.height, left, top]);

  const { setProperties, setPropertyComplete } = useLiveSliderWriter({
    nodeId: id,
    nodeType
  });

  const handleLeftChange = useCallback(
    (_: React.ChangeEvent<HTMLInputElement> | null, value: number) => {
      setProperties({ left: Math.max(0, Math.round(value)) });
    },
    [setProperties]
  );
  const handleTopChange = useCallback(
    (_: React.ChangeEvent<HTMLInputElement> | null, value: number) => {
      setProperties({ top: Math.max(0, Math.round(value)) });
    },
    [setProperties]
  );

  return (
    <div className="paste-body nt-web-paste-body-baa03f-styles" data-bespoke-body="Paste">
      <HandleColumn id={id} properties={imageHandles} />
      <div className="preview-area">
        <ImagePreview
          value={previewValue ?? baseValue}
          message={t("i18n-next80.paste.connectInputs")}
        />
        {overlayRect && (
          <div
            className="overlay-rect"
            style={{
              left: `${overlayRect.leftPct}%`,
              top: `${overlayRect.topPct}%`,
              width: `${overlayRect.widthPct}%`,
              height: `${overlayRect.heightPct}%`
            }}
          />
        )}
        {previewRef?.width != null && previewRef.height != null && (
          <MediaLabel corner="bottom-right">
            {previewRef.width} × {previewRef.height}
          </MediaLabel>
        )}
      </div>

      <FlexRow className="controls-row" align="flex-end" gap={0.5}>
        <div className="coord-field">
          {leftProperty && (
            <NumberInput
              id={`paste-left-${id}`}
              nodeId={id}
              name="left"
              description={leftProperty.description ?? t("i18n-next80.paste.leftOffset")}
              value={left}
              min={leftProperty.min ?? 0}
              max={leftProperty.max ?? 4096}
              size="small"
              color="secondary"
              inputType="int"
              showSlider={false}
              onChange={handleLeftChange}
              onChangeComplete={setPropertyComplete}
            />
          )}
        </div>
        <div className="coord-field">
          {topProperty && (
            <NumberInput
              id={`paste-top-${id}`}
              nodeId={id}
              name="top"
              description={topProperty.description ?? t("i18n-next80.paste.topOffset")}
              value={top}
              min={topProperty.min ?? 0}
              max={topProperty.max ?? 4096}
              size="small"
              color="secondary"
              inputType="int"
              showSlider={false}
              onChange={handleTopChange}
              onChangeComplete={setPropertyComplete}
            />
          )}
        </div>
      </FlexRow>

      {!isOutputNode && (
        <div className="outputs-row">
          <NodeOutputs id={id} outputs={nodeMetadata.outputs} />
        </div>
      )}

      {status === "running" && <NodeProgress id={id} workflowId={workflowId} />}
    </div>
  );
};

export const PasteBody = memo(PasteBodyInner);
PasteBody.displayName = "PasteBody";

export { PASTE_NODE_TYPE };
export default PasteBody;
