import { useAsset } from "../../serverState/useAsset";
import PropertyLabel from "../node/PropertyLabel";
import { PropertyProps } from "../node/PropertyInput";
import PropertyDropzone from "./PropertyDropzone";
import { memo, useState } from "react";
import { useTranslation } from "react-i18next";
import isEqual from "../../utils/isEqual";
import { EditorButton, NodeTextField } from "../ui_primitives";
import { useOptionalNodes } from "../../contexts/NodeContext";
import AudioVisualizer from "../common/AudioVisualizer";
import { useRealtimeAudioStream } from "../../hooks/useRealtimeAudioStream";
import "./AudioProperty.css";

const AudioProperty = (props: PropertyProps) => {
  const { t } = useTranslation("translation", { keyPrefix: "i18n-next47" });
  const id = `audio-${props.property.name}-${props.propertyIndex}`;
  const { asset, uri } = useAsset({ audio: props.value });
  const showRecorder =
    props.nodeType === "nodetool.input.AudioInput" ||
    props.nodeType === "nodetool.constant.Audio";
  const isRealtime = props.nodeType === "nodetool.input.RealtimeAudioInput";
  const findNode = useOptionalNodes((state) => state.findNode, null);
  const rfNode = findNode?.(props.nodeId);
  const inputNodeName =
    (rfNode?.data?.properties?.name as string) ||
    props.nodeId;
  const [sampleRate, setSampleRate] = useState<number>(44100);
  const { isStreaming, toggle, stream, version } =
    useRealtimeAudioStream(inputNodeName, sampleRate);

  if (isRealtime) {
    return (
      <div className="audio-property">
        <div className="realtime-audio-controls">
          {isStreaming ? (
            <div
              className="realtime-visualizer"
              aria-label={t("audio.realtimeVisualizer")}
            >
              <AudioVisualizer
                stream={stream}
                version={version}
                height={140}
              />
            </div>
          ) : (
            <div
              role="button"
              tabIndex={0}
              className="realtime-idle"
              onClick={toggle}
              onKeyDown={(e) => { if (e.key === "Enter" || e.key === " ") { e.preventDefault(); toggle(); } }}
            >
              {t("audio.clickToStartMicrophone")}
            </div>
          )}
          <div className="controls-row">
            <NodeTextField
              className="sample-rate-input"
              aria-label="Hz"
              placeholder="Hz"
              type="number"
              value={sampleRate}
              onChange={(e) => setSampleRate(Number(e.target.value))}
              disabled={isStreaming}
              inputProps={{
                min: 8000,
                max: 48000,
                step: 1000
              }}
            />
            <EditorButton
              size="large"
              variant={isStreaming ? "contained" : "outlined"}
              color={isStreaming ? "error" : "primary"}
              onClick={toggle}
              className="nt-web-audio-property-0eacdc-sx-1"
            >
              {isStreaming ? t("audio.stop") : t("audio.startMic")}
            </EditorButton>
          </div>
        </div>
      </div>
    );
  }

  return (
    <div className="audio-property">
      <PropertyLabel
        name={props.property.name}
        description={props.property.description}
        id={id}
      />
      <PropertyDropzone
        asset={asset}
        uri={uri || ""}
        onChange={props.onChange}
        contentType="audio"
        props={props}
        showRecorder={showRecorder}
      />
    </div>
  );
};

export default memo(AudioProperty, isEqual);
