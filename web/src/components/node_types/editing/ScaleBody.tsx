/**
 * ScaleBody — bespoke body for `nodetool.image.Scale`.
 *
 * Preview on top, single 0–10 scale slider below. The badge shows the
 * resulting dimensions whenever the upstream image carries width/height,
 * so users can preview the geometric effect before running.
 */

import React, { memo, useCallback, useMemo } from "react";
import { useTranslation } from "react-i18next";

import { MediaLabel, NodeSlider } from "../../ui_primitives";
import HandleColumn from "../../node/HandleColumn";
import ImagePreview from "./ImagePreview";
import { NodeOutputs } from "../../node/NodeOutputs";
import NodeProgress from "../../node/NodeProgress";

import type { NodeMetadata } from "../../../stores/ApiTypes";
import type { NodeData } from "../../../stores/NodeData";
import { useLiveSliderWriter } from "../../../hooks/nodes/useLiveSliderWriter";
import { useNodeOutput } from "../../../hooks/nodes/useNodeIO";
import { SCALE_NODE_TYPE } from "../../../constants/nodeTypes";
import {
  isNumber,
  isObjectLike,
  isString
} from "../../../utils/typePredicates";
import "./editingBodies.css";

const extractImageRef = (
  value: unknown
) => {
  if (!value || !isObjectLike(value)) {
    return {};
  }
  const v = value as Record<string, unknown>;
  return {
    uri: isString(v.uri) ? v.uri : undefined,
    data: v.data,
    width: isNumber(v.width) ? v.width : undefined,
    height: isNumber(v.height) ? v.height : undefined
  };
};

interface ScaleBodyProps {
  id: string;
  nodeType: string;
  nodeMetadata: NodeMetadata;
  data: NodeData;
  workflowId: string;
  status?: string;
  isOutputNode: boolean;
}

const SCALE_MIN = 0;
const SCALE_MAX = 10;

const ScaleBodyInner: React.FC<ScaleBodyProps> = ({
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
  const imageProperty = useMemo(
    () => properties.filter((p) => p.name === "image"),
    [properties]
  );

  const props = data.properties ?? {};
  const scale = Math.max(
    SCALE_MIN,
    Math.min(SCALE_MAX, Number(props.scale ?? 1))
  );

  const previewValue = useNodeOutput(workflowId, id);
  const previewDims = useMemo(() => extractImageRef(previewValue), [previewValue]);

  const { setProperty, setPropertyComplete } = useLiveSliderWriter({
    nodeId: id,
    nodeType
  });

  const handleScaleChange = useCallback(
    (_: Event, v: number | number[]) => {
      const next = Array.isArray(v) ? v[0] : v;
      setProperty("scale", Math.round(next * 100) / 100);
    },
    [setProperty]
  );

  const handleScaleCommitted = useCallback(
    () => setPropertyComplete(),
    [setPropertyComplete]
  );

  return (
    <div
      className="nt-editing-body scale-body"
      data-control-gap="xs"
      style={{ "--nt-ctrl-value-min-width": "32px" } as React.CSSProperties}
      data-bespoke-body="Scale"
    >
      <HandleColumn id={id} properties={imageProperty} />
      <div className="preview-area">
        <ImagePreview value={previewValue} />
        {previewDims.width != null && previewDims.height != null && (
          <MediaLabel corner="bottom-right">
            {previewDims.width} × {previewDims.height}
          </MediaLabel>
        )}
      </div>

      <div className="controls">
        <span className="ctrl-label">{t("i18n-next46.scale.scale")}</span>
        <NodeSlider
          min={SCALE_MIN}
          max={SCALE_MAX}
          step={0.1}
          value={scale}
          onChange={handleScaleChange}
          onChangeCommitted={handleScaleCommitted}
          aria-label={t("i18n-next46.scale.scaleFactor")}
        />
        <span className="ctrl-value">{scale.toFixed(2)}×</span>
      </div>

      {!isOutputNode && (
        <div className="outputs-row">
          <NodeOutputs id={id} outputs={nodeMetadata.outputs} />
        </div>
      )}

      {status === "running" && <NodeProgress id={id} workflowId={workflowId} />}
    </div>
  );
};

export const ScaleBody = memo(ScaleBodyInner);
ScaleBody.displayName = "ScaleBody";

export { SCALE_NODE_TYPE };
export default ScaleBody;
