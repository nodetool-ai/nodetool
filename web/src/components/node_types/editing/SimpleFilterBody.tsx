/**
 * SimpleFilterBody — bespoke body for stateless one-input image filters.
 *
 * Today: `lib.image.filter.Invert`, `lib.image.filter.ConvertToGrayscale`.
 * Both nodes take a single `image` input and have no other parameters, so
 * the bespoke body is a "Before / After" toggle preview — the Before tab
 * shows the upstream value flowing into `image`, the After tab shows the
 * node's own output. There are no controls to render; the preview itself
 * is the differentiator from a generic body.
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
import "./editingBodies.css";

type SimpleFilterTab = "before" | "after";

const TabPreview: React.FC<{
  value: unknown;
  placeholder: string;
  tab: SimpleFilterTab;
}> = memo(({ value, placeholder, tab }) => (
  <div className={`image-preview preview-${tab}`} data-preview-tab={tab}>
    <ImagePreview
      value={value}
      message={placeholder}
      placeholderClassName="preview-empty"
    />
  </div>
));
TabPreview.displayName = "SimpleFilterImagePreview";

interface SimpleFilterBodyProps {
  id: string;
  nodeType: string;
  nodeMetadata: NodeMetadata;
  data: NodeData;
  workflowId: string;
  status?: string;
  isOutputNode: boolean;
}

const SimpleFilterBodyInner: React.FC<SimpleFilterBodyProps> = ({
  id,
  nodeMetadata,
  data,
  workflowId,
  status,
  isOutputNode
}) => {
  const { t } = useTranslation();

  const [tab, setTab] = useState<SimpleFilterTab>("after");

  const properties = nodeMetadata.properties ?? [];
  const imageProperty = useMemo(
    () => properties.filter((p) => p.name === "image"),
    [properties]
  );

  const beforeValue = useUpstreamValue(
    workflowId,
    id,
    "image",
    data.properties?.image
  );
  const afterValue = useNodeOutput(workflowId, id);

  const handleTabChange = useCallback(
    (_: React.MouseEvent<HTMLElement>, next: string | null) => {
      if (next !== "before" && next !== "after") return;
      setTab(next);
    },
    []
  );

  return (
    <div
      className="nt-editing-body simple-filter-body"
      data-bespoke-body="SimpleFilter"
    >
      <HandleColumn id={id} properties={imageProperty} />
      <div className={`preview-area preview-${tab}`} data-preview-tab={tab}>
        {tab === "before" ? (
          <TabPreview
            tab="before"
            value={beforeValue}
            placeholder={t("i18n-next46.simpleFilter.connectImage")}
          />
        ) : (
          <TabPreview
            tab="after"
            value={afterValue}
            placeholder={t("i18n-next46.simpleFilter.runToSeeResult")}
          />
        )}
      </div>

      <FlexColumn className="preview-tab-bar" gap={0.5}>
        <FlexRow className="tab-toggle-row" align="center" gap={0.5}>
          <ToggleGroup
          quiet
            className="tab-toggle"
            size="small"
            value={tab}
            exclusive
            onChange={handleTabChange}
            aria-label={t("i18n-next46.simpleFilter.previewTab")}
          >
            <ToggleOption
              className="tab-option tab-option-before"
              value="before"
              aria-label={t("i18n-next46.simpleFilter.before")}
            >
              {t("i18n-next46.simpleFilter.before")}
            </ToggleOption>
            <ToggleOption
              className="tab-option tab-option-after"
              value="after"
              aria-label={t("i18n-next46.simpleFilter.after")}
            >
              {t("i18n-next46.simpleFilter.after")}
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

export const SimpleFilterBody = memo(SimpleFilterBodyInner);
SimpleFilterBody.displayName = "SimpleFilterBody";

export default SimpleFilterBody;
