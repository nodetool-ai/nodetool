/**
 * ExtractVideoFrameBody — bespoke body for `nodetool.video.ExtractFrame`.
 *
 * Top: a realtime video preview. The frame currently shown in the `<video>`
 * element IS the frame the node will extract — scrubbing the timeline, stepping
 * frame-by-frame, or typing a frame number seeks the preview and writes the
 * node's `time` (seconds) property, so the editor preview and the extracted
 * output stay in lockstep.
 *
 * Bottom: transport controls (step / play / mute) and a Frame + Timecode
 * footer. Frame is the editable extraction selector; Timecode mirrors it
 * read-only (SMPTE-style HH:MM:SS:FF derived from the detected frame rate).
 *
 * Frame rate is estimated from `requestVideoFrameCallback` presentation deltas
 * during playback (default 30fps until refined); the extracted point itself is
 * always stored in seconds, so the frame number is purely a UI convenience.
 */

import React, {
  memo,
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState
} from "react";
import { useTranslation } from "react-i18next";
import { MovieIcon, PlayArrowIcon, PauseIcon, SkipPreviousIcon, SkipNextIcon, VolumeUpIcon, VolumeOffIcon, DownloadIcon } from "@nodetool-ai/ui/icons";

import { CheckerDropzone, NodeSlider, SPACING, ToolbarIconButton } from "../../ui_primitives";
import HandleColumn from "../../node/HandleColumn";
import NumberInput from "../../inputs/NumberInput";
import { NodeOutputs } from "../../node/NodeOutputs";
import NodeProgress from "../../node/NodeProgress";

import type { NodeMetadata } from "../../../stores/ApiTypes";
import type { NodeData } from "../../../stores/NodeData";
import { useBespokePropertyWriter } from "../../../hooks/nodes/useBespokePropertyWriter";
import { useUpstreamValue } from "../../../hooks/nodes/useNodeIO";
import { useMediaSrc } from "../../../hooks/nodes/useMediaSrc";
import { isFunction } from "../../../utils/typePredicates";
import "./ExtractVideoFrameBody.css";

export { EXTRACT_VIDEO_FRAME_NODE_TYPE } from "./bespokeNodeTypes";

const DEFAULT_FPS = 30;

const clamp = (value: number, min: number, max: number): number =>
  Math.min(Math.max(value, min), max);

const frameOf = (seconds: number, fps: number): number =>
  Math.max(0, Math.round(seconds * fps));

/** SMPTE-style timecode: HH:MM:SS:FF (hours dropped when zero). */
const formatTimecode = (seconds: number, fps: number): string => {
  if (!isFinite(seconds) || seconds < 0) {
    return "00:00:00";
  }
  const totalFrames = frameOf(seconds, fps);
  const frames = totalFrames % fps;
  const totalSeconds = Math.floor(totalFrames / fps);
  const ss = totalSeconds % 60;
  const mm = Math.floor(totalSeconds / 60) % 60;
  const hh = Math.floor(totalSeconds / 3600);
  const pad = (n: number) => n.toString().padStart(2, "0");
  return hh > 0
    ? `${pad(hh)}:${pad(mm)}:${pad(ss)}:${pad(frames)}`
    : `${pad(mm)}:${pad(ss)}:${pad(frames)}`;
};

/**
 * `requestVideoFrameCallback` surface — feature-detected and cast locally so we
 * don't depend on its presence in the ambient DOM lib typings.
 */
interface VideoFrameMeta {
  mediaTime: number;
}
type VideoFrameCallback = (now: number, metadata: VideoFrameMeta) => void;
interface ExtractVideoFrameBodyProps {
  id: string;
  nodeType: string;
  nodeMetadata: NodeMetadata;
  data: NodeData;
  workflowId: string;
  status?: string;
  isOutputNode: boolean;
}

const ExtractVideoFrameBodyInner: React.FC<ExtractVideoFrameBodyProps> = ({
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
  const videoProperty = useMemo(
    () => properties.filter((p) => p.name === "video"),
    [properties]
  );

  const videoValue = useUpstreamValue(
    workflowId,
    id,
    "video",
    data.properties?.video
  );
  const videoSrc = useMediaSrc(videoValue, "video");

  const { setProperty, setPropertyComplete } = useBespokePropertyWriter({
    nodeId: id,
    nodeType
  });

  const videoRef = useRef<HTMLVideoElement>(null);
  // Latest stored extraction point — read on metadata load to position the
  // preview without re-running this effect on every keystroke.
  const storedTime = Number(data.properties?.time ?? 0) || 0;
  const storedTimeRef = useRef(storedTime);
  storedTimeRef.current = storedTime;

  const [currentTime, setCurrentTime] = useState(storedTime);
  const [duration, setDuration] = useState(0);
  const [isPlaying, setIsPlaying] = useState(false);
  const [muted, setMuted] = useState(false);
  const [fps, setFps] = useState(DEFAULT_FPS);

  // Estimate frame rate from presentation-time deltas while frames advance.
  const fpsSamplesRef = useRef<{ last: number; deltas: number[] }>({
    last: -1,
    deltas: []
  });
  useEffect(() => {
    const video = videoRef.current;
    if (!video || !isFunction(video.requestVideoFrameCallback)) {
      return;
    }
    fpsSamplesRef.current = { last: -1, deltas: [] };
    let cancelled = false;
    let handle = 0;
    const onFrame: VideoFrameCallback = (_now, metadata) => {
      const sample = fpsSamplesRef.current;
      const prev = sample.last;
      sample.last = metadata.mediaTime;
      if (prev >= 0) {
        const dt = metadata.mediaTime - prev;
        if (dt > 0.005 && dt < 0.2) {
          sample.deltas.push(dt);
          if (sample.deltas.length > 12) {
            sample.deltas.shift();
          }
          const sorted = [...sample.deltas].sort((a, b) => a - b);
          const median = sorted[Math.floor(sorted.length / 2)];
          const estimate = Math.round(1 / median);
          if (estimate >= 1 && estimate <= 240) {
            setFps((current) => (current === estimate ? current : estimate));
          }
        }
      }
      if (!cancelled) {
        handle = video.requestVideoFrameCallback!(onFrame);
      }
    };
    handle = video.requestVideoFrameCallback(onFrame);
    return () => {
      cancelled = true;
      video.cancelVideoFrameCallback?.(handle);
    };
  }, [videoSrc]);

  const seekTo = useCallback((time: number) => {
    const video = videoRef.current;
    if (!video) {
      return;
    }
    const max = video.duration || 0;
    const next = clamp(time, 0, max || time);
    video.currentTime = next;
    setCurrentTime(next);
  }, []);

  const commit = useCallback(
    (time: number) => {
      setProperty("time", time);
      setPropertyComplete();
    },
    [setProperty, setPropertyComplete]
  );

  // Commit the live position straight off the element, so drag-end / blur
  // handlers don't depend on the `currentTime` state having flushed yet.
  const commitCurrent = useCallback(() => {
    const video = videoRef.current;
    if (video) {
      commit(video.currentTime);
    }
  }, [commit]);

  const handleLoadedMetadata = useCallback(() => {
    const video = videoRef.current;
    if (!video) {
      return;
    }
    setDuration(video.duration || 0);
    const start = clamp(storedTimeRef.current, 0, video.duration || 0);
    video.currentTime = start;
    setCurrentTime(start);
  }, []);

  const handleTimeUpdate = useCallback(() => {
    const video = videoRef.current;
    if (video) {
      setCurrentTime(video.currentTime);
    }
  }, []);

  const handleTogglePlay = useCallback(() => {
    const video = videoRef.current;
    if (!video) {
      return;
    }
    if (video.paused) {
      void video.play();
    } else {
      video.pause();
    }
  }, []);

  const handlePlay = useCallback(() => setIsPlaying(true), []);
  const handlePause = useCallback(() => {
    setIsPlaying(false);
    const video = videoRef.current;
    // Pausing fixes the extraction point at the frame the user landed on.
    if (video) {
      commit(video.currentTime);
    }
  }, [commit]);

  const handleScrub = useCallback(
    (_e: Event, value: number | number[]) => {
      const next = Array.isArray(value) ? value[0] : value;
      seekTo(next);
      // setProperty debounces the auto-run; the final value is committed on
      // pointer release below.
      setProperty("time", next);
    },
    [seekTo, setProperty]
  );

  const stepFrame = useCallback(
    (direction: 1 | -1) => {
      const video = videoRef.current;
      if (!video) {
        return;
      }
      if (!video.paused) {
        video.pause();
      }
      const next = clamp(
        video.currentTime + direction / fps,
        0,
        video.duration || video.currentTime
      );
      seekTo(next);
      commit(next);
    },
    [fps, seekTo, commit]
  );

  const handleFrameChange = useCallback(
    (value: number) => {
      seekTo(value / fps);
      setProperty("time", value / fps);
    },
    [fps, seekTo, setProperty]
  );

  const handleToggleMute = useCallback(() => {
    setMuted((prev) => {
      const next = !prev;
      if (videoRef.current) {
        videoRef.current.muted = next;
      }
      return next;
    });
  }, []);

  // Draw the frame currently shown in the `<video>` element to a canvas at its
  // native resolution and download it as a PNG. This is the same frame the node
  // extracts, so what you see is what you save.
  const handleDownloadFrame = useCallback(() => {
    const video = videoRef.current;
    if (!video || !video.videoWidth || !video.videoHeight) {
      return;
    }
    const canvas = document.createElement("canvas");
    canvas.width = video.videoWidth;
    canvas.height = video.videoHeight;
    const ctx = canvas.getContext("2d");
    if (!ctx) {
      return;
    }
    try {
      ctx.drawImage(video, 0, 0, canvas.width, canvas.height);
    } catch {
      // Cross-origin frames taint the canvas; nothing to download in that case.
      return;
    }
    canvas.toBlob((blob) => {
      if (!blob) {
        return;
      }
      const url = URL.createObjectURL(blob);
      const link = document.createElement("a");
      link.href = url;
      link.download = `frame-${frameOf(video.currentTime, fps)}.png`;
      link.click();
      URL.revokeObjectURL(url);
    }, "image/png");
  }, [fps]);

  const isRunning = status === "running";
  const frame = frameOf(currentTime, fps);
  const maxFrame = frameOf(duration, fps);

  return (
    <div
     
      className="extract-video-frame-body nt-web-extract-video-frame-body-5149b0-styles"
      data-bespoke-body="ExtractVideoFrame"
    >
      <HandleColumn id={id} properties={videoProperty} />

      <div className="preview-area">
        {videoSrc ? (
          <video
            ref={videoRef}
            className="nodrag nopan"
            src={videoSrc}
            crossOrigin="anonymous"
            muted={muted}
            playsInline
            aria-label={t("i18n-next46.extractVideoFrame.videoPreview")}
            onLoadedMetadata={handleLoadedMetadata}
            onTimeUpdate={handleTimeUpdate}
            onPlay={handlePlay}
            onPause={handlePause}
            onClick={handleTogglePlay}
          />
        ) : (
          <CheckerDropzone
            message={t("i18n-next46.extractVideoFrame.connectVideo")}
            icon={<MovieIcon />}
          />
        )}
      </div>

      <NodeSlider
        className="scrubber nopan"
        min={0}
        max={duration || 0}
        step={0.01}
        value={currentTime}
        onChange={handleScrub}
        onChangeCommitted={commitCurrent}
        disabled={!videoSrc}
        aria-label={t("i18n-next46.extractVideoFrame.seekVideo")}
      />

      <div className="transport">
        <span className="time-display">
          {formatTimecode(currentTime, fps)} / {formatTimecode(duration, fps)}
        </span>
        <div className="transport-buttons">
          <ToolbarIconButton
            icon={<SkipPreviousIcon />}
            tooltip={t("i18n-next46.extractVideoFrame.previousFrame")}
            ariaLabel={t("i18n-next46.extractVideoFrame.previousFrame")}
            disabled={!videoSrc}
            onClick={() => stepFrame(-1)}
          />
          <ToolbarIconButton
            icon={isPlaying ? <PauseIcon /> : <PlayArrowIcon />}
            tooltip={isPlaying ? t("i18n-next46.extractVideoFrame.pause") : t("i18n-next46.extractVideoFrame.play")}
            ariaLabel={isPlaying ? t("i18n-next46.extractVideoFrame.pause") : t("i18n-next46.extractVideoFrame.play")}
            disabled={!videoSrc}
            onClick={handleTogglePlay}
          />
          <ToolbarIconButton
            icon={<SkipNextIcon />}
            tooltip={t("i18n-next46.extractVideoFrame.nextFrame")}
            ariaLabel={t("i18n-next46.extractVideoFrame.nextFrame")}
            disabled={!videoSrc}
            onClick={() => stepFrame(1)}
          />
        </div>
        <div className="transport-actions">
          <ToolbarIconButton
            icon={muted ? <VolumeOffIcon /> : <VolumeUpIcon />}
            tooltip={muted ? t("i18n-next46.extractVideoFrame.unmute") : t("i18n-next46.extractVideoFrame.mute")}
            ariaLabel={muted ? t("i18n-next46.extractVideoFrame.unmute") : t("i18n-next46.extractVideoFrame.mute")}
            disabled={!videoSrc}
            onClick={handleToggleMute}
          />
          <ToolbarIconButton
            icon={<DownloadIcon />}
            tooltip={t("i18n-next46.extractVideoFrame.downloadFrame")}
            ariaLabel={t("i18n-next46.extractVideoFrame.downloadFrame")}
            disabled={!videoSrc}
            onClick={handleDownloadFrame}
          />
        </div>
      </div>

      <div className="footer">
        <div className="field">
          <span className="field-label">{t("i18n-next46.extractVideoFrame.frame")}</span>
          <div className="frame-field">
            <NumberInput
              id={`extract-frame-${id}`}
              nodeId={id}
              name="frame"
              description={t("i18n-next46.extractVideoFrame.frameDescription")}
              value={frame}
              onChange={(_, v) => handleFrameChange(Math.round(v))}
              onChangeComplete={commitCurrent}
              min={0}
              max={maxFrame > 0 ? maxFrame : undefined}
              inputType="int"
              showSlider={false}
              hideLabel
            />
          </div>
        </div>
        <div className="field">
          <span className="field-label">{t("i18n-next46.extractVideoFrame.timecode")}</span>
          <span className="timecode-readout">
            {formatTimecode(currentTime, fps)}
          </span>
        </div>
      </div>

      {!isOutputNode && (
        <div className="outputs-row">
          <NodeOutputs id={id} outputs={nodeMetadata.outputs} />
        </div>
      )}

      {isRunning && <NodeProgress id={id} workflowId={workflowId} />}
    </div>
  );
};

export const ExtractVideoFrameBody = memo(ExtractVideoFrameBodyInner);
ExtractVideoFrameBody.displayName = "ExtractVideoFrameBody";

export default ExtractVideoFrameBody;
