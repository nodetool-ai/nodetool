/**
 * MaskBody — bespoke body for `lib.image.Mask`.
 *
 * Three image inputs (image1, image2, mask) and a tabbed preview that
 * shows each of them plus the composite result. No controls — the node's
 * compositing behaviour is entirely driven by the inputs.
 */

import React, { memo, useCallback, useMemo, useState } from "react";
import { useTranslation } from "react-i18next";

import {
  FlexColumn,
  FlexRow,
  ToggleGroup,
  ToggleOption
} from "../../ui_primitives";
import HandleColumn from "../../node/HandleColumn";
import ImagePreview from "./ImagePreview";
import { NodeOutputs } from "../../node/NodeOutputs";
import NodeProgress from "../../node/NodeProgress";

import type { NodeMetadata } from "../../../stores/ApiTypes";
import type { NodeData } from "../../../stores/NodeData";
import {
  useNodeOutput,
  useUpstreamValue
} from "../../../hooks/nodes/useNodeIO";
import { MASK_NODE_TYPE } from "../../../constants/nodeTypes";
import "./editingBodies.css";

type MaskTab = "image1" | "image2" | "mask" | "result";

interface MaskBodyProps {
  id: string;
  nodeType: string;
  nodeMetadata: NodeMetadata;
  data: NodeData;
  workflowId: string;
  status?: string;
  isOutputNode: boolean;
}

const MaskBodyInner: React.FC<MaskBodyProps> = ({
  id,
  nodeMetadata,
  data,
  workflowId,
  status,
  isOutputNode
}) => {
  const { t } = useTranslation();

  const [tab, setTab] = useState<MaskTab>("result");

  const properties = nodeMetadata.properties ?? [];
  const imageHandles = useMemo(
    () =>
      properties.filter(
        (p) => p.name === "image1" || p.name === "image2" || p.name === "mask"
      ),
    [properties]
  );

  const image1 = useUpstreamValue(
    workflowId,
    id,
    "image1",
    data.properties?.image1
  );
  const image2 = useUpstreamValue(
    workflowId,
    id,
    "image2",
    data.properties?.image2
  );
  const mask = useUpstreamValue(workflowId, id, "mask", data.properties?.mask);
  const result = useNodeOutput(workflowId, id);

  const tabValue: unknown =
    tab === "image1"
      ? image1
      : tab === "image2"
        ? image2
        : tab === "mask"
          ? mask
          : result;

  const handleTabChange = useCallback(
    (_: React.MouseEvent<HTMLElement>, next: string | null) => {
      if (next !== "image1" && next !== "image2" && next !== "mask" && next !== "result") {
        return;
      }
      setTab(next);
    },
    []
  );

  return (
    <div className="nt-editing-body mask-body" data-bespoke-body="Mask">
      <HandleColumn id={id} properties={imageHandles} />
      <div className="preview-area">
        <ImagePreview value={tabValue} message={t(`screen_editor.nodeEditing.mask.placeholders.${tab}`)} />
      </div>

      <FlexColumn className="controls" gap={0.5}>
        <FlexRow align="center" gap={0.5}>
          <ToggleGroup
          quiet
            className="tab-toggle"
            size="small"
            value={tab}
            exclusive
            onChange={handleTabChange}
            aria-label={t("screen_editor.nodeEditing.mask.previewTab")}
          >
            <ToggleOption value="image1" aria-label={t("screen_editor.nodeEditing.mask.image1")}>
              {t("screen_editor.nodeEditing.mask.image1Short")}
            </ToggleOption>
            <ToggleOption value="image2" aria-label={t("screen_editor.nodeEditing.mask.image2")}>
              {t("screen_editor.nodeEditing.mask.image2Short")}
            </ToggleOption>
            <ToggleOption value="mask" aria-label={t("screen_editor.nodeEditing.mask.mask")}>
              {t("screen_editor.nodeEditing.mask.mask")}
            </ToggleOption>
            <ToggleOption value="result" aria-label={t("screen_editor.nodeEditing.mask.result")}>
              {t("screen_editor.nodeEditing.mask.result")}
            </ToggleOption>
          </ToggleGroup>
        </FlexRow>
      </FlexColumn>

      {!isOutputNode && (
        <div className="outputs-row">
          <NodeOutputs id={id} outputs={nodeMetadata.outputs} />
        </div>
      )}

      {status === "running" && <NodeProgress id={id} workflowId={workflowId} />}
    </div>
  );
};

export const MaskBody = memo(MaskBodyInner);
MaskBody.displayName = "MaskBody";

export { MASK_NODE_TYPE };
export default MaskBody;
