import { useMemo } from "react";
import { useTranslation } from "react-i18next";
import { useTheme } from "@mui/material/styles";

import { EditorButton, Text, Box } from "../ui_primitives";
import ErrorBanner from "../support/ErrorBanner";
import { SettingsInputComponentIcon } from "@nodetool-ai/ui/icons";
import {
  VideoRecorderProps,
  useVideoRecorder
} from "../../hooks/browser/useVideoRecorder";
import Select from "../inputs/Select";
import "./VideoRecorder.css";

interface VideoRecorderViewProps extends VideoRecorderProps {
  /**
   * Render nothing when the machine reports no camera. A drop zone offers the
   * camera as a second way in, so on a machine without one it should not
   * show a control that can only fail.
   */
  hideWhenUnavailable?: boolean;
}

const VideoRecorder = ({
  hideWhenUnavailable = false,
  ...props
}: VideoRecorderViewProps) => {
  const { t } = useTranslation();
  const theme = useTheme();
  const {
    error,
    videoRef,
    handleRecord,
    isRecording,
    isPreviewing,
    isLoading,
    startPreview,
    stopStream,
    videoInputDevices,
    audioInputDevices,
    isDeviceListVisible,
    toggleDeviceListVisibility,
    selectedVideoDeviceId,
    selectedAudioDeviceId,
    handleVideoDeviceChange,
    handleAudioDeviceChange
  } = useVideoRecorder(props);

  const videoDeviceOptions = useMemo(() => {
    const options = videoInputDevices.map((device) => ({
      value: device.deviceId,
      label: device.label
    }));
    if (!options.some((option) => option.value === "")) {
      return [
        { value: "", label: t("screen_timeline.video.systemDefaultCamera") },
        ...options
      ];
    }
    return options;
  }, [videoInputDevices]);

  const audioDeviceOptions = useMemo(() => {
    const options = audioInputDevices.map((device) => ({
      value: device.deviceId,
      label: device.label
    }));
    if (!options.some((option) => option.value === "")) {
      return [
        { value: "", label: t("screen_timeline.video.systemDefaultInput") },
        ...options
      ];
    }
    return options;
  }, [audioInputDevices]);

  if (hideWhenUnavailable && videoInputDevices.length === 0 && !isPreviewing) {
    return null;
  }

  return (
    <Box className="videorecorder nt-web-video-recorder-2e62a5-styles">
      {!isPreviewing ? (
        <EditorButton
          onClick={startPreview}
          className="preview-button nodrag"
          variant="text"
          density="compact"
          loading={isLoading}
        >
          {t("screen_timeline.video.startCamera")}
        </EditorButton>
      ) : (
        <>
          <EditorButton
            onClick={handleRecord}
            className={`record-button nodrag ${isRecording ? " recording" : ""}`}
            variant="text"
            density="compact"
            loading={isLoading}
          >
            {isRecording
              ? t("screen_timeline.video.stop")
              : t("screen_timeline.video.record")}
          </EditorButton>
          {!isRecording && (
            <EditorButton
              onClick={stopStream}
              className="stop-button nodrag"
              variant="text"
              density="compact"
            >
              {t("screen_timeline.video.close")}
            </EditorButton>
          )}
        </>
      )}

      <EditorButton
        className="nodrag device-button"
        onClick={toggleDeviceListVisibility}
        variant="text"
        density="compact"
        aria-label={t("screen_timeline.video.toggleDeviceList")}
      >
        {isDeviceListVisible ? (
          <SettingsInputComponentIcon className="toggle-on" />
        ) : (
          <SettingsInputComponentIcon className="toggle-off" />
        )}
      </EditorButton>
      {error && (
        <ErrorBanner
          compact
          report={{
            source: "operation-failure",
            summary: "Video recorder error",
            errorText: error
          }}
        >
          {error}
        </ErrorBanner>
      )}

      {isPreviewing && (
        <video
          ref={videoRef}
          className="video-preview"
          aria-label={t("screen_timeline.video.cameraPreview")}
          autoPlay
          playsInline
          muted
        />
      )}

      {isDeviceListVisible && (
        <div className="device-list" style={{ margin: theme.spacing(1.5) }}>
          {videoInputDevices.length > 0 ? (
            <>
              <Text
                size="smaller"
                weight={600}
                sx={{ color: theme.vars.palette.text.primary }} className="nt-web-video-recorder-2e62a5-sx-1"
              >
                {t("screen_timeline.video.camera")}
              </Text>
              <div
                className={`device-select${
                  isRecording || isLoading ? " disabled" : ""
                }`}
              >
                <Select
                  options={videoDeviceOptions}
                  value={selectedVideoDeviceId}
                  onChange={handleVideoDeviceChange}
                  placeholder={t("screen_timeline.video.systemDefaultCamera")}
                  label={t("screen_timeline.video.camera")}
                  tabIndex={isRecording || isLoading ? -1 : 0}
                />
              </div>
            </>
          ) : (
            <Text
              size="small"
              sx={{ color: theme.vars.palette.warning.contrastText }} className="nt-web-video-recorder-2e62a5-sx-2"
            >
              {t("screen_timeline.video.noVideoDevices")}
            </Text>
          )}

          {audioInputDevices.length > 0 && (
            <>
              <Text
                size="smaller"
                weight={600}
                sx={{ color: theme.vars.palette.text.primary }} className="nt-web-video-recorder-2e62a5-sx-3"
              >
                {t("screen_timeline.video.microphone")}
              </Text>
              <div
                className={`device-select${
                  isRecording || isLoading ? " disabled" : ""
                }`}
              >
                <Select
                  options={audioDeviceOptions}
                  value={selectedAudioDeviceId}
                  onChange={handleAudioDeviceChange}
                  placeholder={t("screen_timeline.video.systemDefaultInput")}
                  label={t("screen_timeline.video.microphone")}
                  tabIndex={isRecording || isLoading ? -1 : 0}
                />
              </div>
            </>
          )}
        </div>
      )}
    </Box>
  );
};

export default VideoRecorder;
