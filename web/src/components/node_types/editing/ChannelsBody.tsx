/**
 * ChannelsBody — bespoke body for `nodetool.image.Channels`.
 *
 * Top: image preview rendered through the currently selected channel
 * (the server output is already single-channel grayscale; we just show it).
 * Bottom: segmented control to pick R / G / B / A / Luminance.
 */

import React, { memo, useCallback, useMemo } from "react";
import { useTranslation } from "react-i18next";

import { SPACING, FlexColumn, FlexRow, ToggleGroup, ToggleOption } from "../../ui_primitives";
import HandleColumn from "../../node/HandleColumn";
import ImagePreview from "./ImagePreview";
import { NodeOutputs } from "../../node/NodeOutputs";
import NodeProgress from "../../node/NodeProgress";

import type { NodeMetadata } from "../../../stores/ApiTypes";
import type { NodeData } from "../../../stores/NodeData";
import { useLiveSliderWriter } from "../../../hooks/nodes/useLiveSliderWriter";
import { useNodeOutput } from "../../../hooks/nodes/useNodeIO";
import { CHANNELS_NODE_TYPE } from "../../../constants/nodeTypes";
import "./ChannelsBody.css";

type Channel = "red" | "green" | "blue" | "alpha" | "luminance";

const CHANNELS: ReadonlyArray<{ value: Channel; short: string; label: string }> = [
  { value: "red", short: "R", label: "Red" },
  { value: "green", short: "G", label: "Green" },
  { value: "blue", short: "B", label: "Blue" },
  { value: "alpha", short: "A", label: "Alpha" },
  { value: "luminance", short: "L", label: "Luminance" }
];

const CHANNEL_VALUES = new Set<Channel>(CHANNELS.map((c) => c.value));

interface ChannelsBodyProps {
  id: string;
  nodeType: string;
  nodeMetadata: NodeMetadata;
  data: NodeData;
  workflowId: string;
  status?: string;
  isOutputNode: boolean;
}

const ChannelsBodyInner: React.FC<ChannelsBodyProps> = ({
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
  const rawChannel = String(props.channel ?? "luminance");
  const channel: Channel = (CHANNEL_VALUES.has(rawChannel as Channel)
    ? (rawChannel as Channel)
    : "luminance");

  const previewValue = useNodeOutput(workflowId, id);

  const { setProperty, setPropertyComplete } = useLiveSliderWriter({
    nodeId: id,
    nodeType
  });

  const handleChannelChange = useCallback(
    (_: React.MouseEvent<HTMLElement>, next: string | string[] | null) => {
      const selected = Array.isArray(next) ? next[0] : next;
      if (!selected || !CHANNEL_VALUES.has(selected as Channel)) return;
      setProperty("channel", selected);
      setPropertyComplete();
    },
    [setProperty, setPropertyComplete]
  );

  return (
    <div
     
      className="channels-body nt-web-channels-body-11a59c-styles"
      data-bespoke-body="Channels"
    >
      <HandleColumn id={id} properties={imageProperty} />
      <div className="preview-area">
        <ImagePreview value={previewValue} />
      </div>

      <FlexColumn className="controls" gap={0.5}>
        <FlexRow align="center" gap={0.5}>
          <ToggleGroup
          quiet
            className="channel-toggle"
            size="small"
            value={channel}
            exclusive
            onChange={handleChannelChange}
            aria-label={t("i18n-next46.channels.channel")}
            fullWidth
            compact
          >
            {CHANNELS.map((c) => (
              <ToggleOption
                key={c.value}
                value={c.value}
                aria-label={t(`i18n-next46.channels.options.${c.value}`)}
                title={t(`i18n-next46.channels.options.${c.value}`)}
              >
                {c.short}
              </ToggleOption>
            ))}
          </ToggleGroup>
        </FlexRow>
      </FlexColumn>

      {!isOutputNode && (
        <div className="outputs-row">
          <NodeOutputs
            id={id}
            outputs={nodeMetadata.outputs}
          />
        </div>
      )}

      {status === "running" && <NodeProgress id={id} workflowId={workflowId} />}
    </div>
  );
};

export const ChannelsBody = memo(ChannelsBodyInner);
ChannelsBody.displayName = "ChannelsBody";

export { CHANNELS_NODE_TYPE };
export default ChannelsBody;
