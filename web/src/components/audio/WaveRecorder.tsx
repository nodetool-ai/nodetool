import { useMemo } from "react";
import { useTranslation } from "react-i18next";
import { useTheme } from "@mui/material/styles";

import { EditorButton, Text, Box } from "../ui_primitives";
import { SettingsInputComponentIcon } from "@nodetool-ai/ui/icons";
import {
  WaveRecorderProps,
  useWaveRecorder
} from "../../hooks/browser/useWaveRecorder";
import Select from "../inputs/Select";
import "./WaveRecorder.css";

const WaveRecorder = (props: WaveRecorderProps) => {
  const { t } = useTranslation();
  const theme = useTheme();
  const {
    error,
    micRef,
    handleRecord,
    isRecording,
    isLoading,
    audioInputDevices,
    isDeviceListVisible,
    toggleDeviceListVisibility,
    selectedInputDeviceId,
    handleInputDeviceChange
  } = useWaveRecorder(props);

  const deviceOptions = useMemo(() => {
    const options = audioInputDevices.map((device) => ({
      value: device.deviceId,
      label:
        device.label === "System default input"
          ? t("batch2_15.audio.systemDefaultInput")
          : /^Microphone \d+$/.test(device.label)
            ? t("batch2_15.audio.microphone", { number: device.label.slice("Microphone ".length) })
            : device.label
    }));
    if (!options.some((option) => option.value === "")) {
      return [{ value: "", label: t("batch2_15.audio.systemDefaultInput") }, ...options];
    }
    return options;
  }, [audioInputDevices, t]);

  const translatedError = error
    ? error === "No media devices available"
      ? t("batch2_15.audio.errors.noMediaDevices")
      : error === "No devices found"
        ? t("batch2_15.audio.errors.noDevicesFound")
        : error === "No audio input devices found"
          ? t("batch2_15.audio.errors.noAudioInputDevices")
          : error.startsWith("Error enumerating devices: ")
            ? t("batch2_15.audio.errors.enumeratingDevices", { error: error.slice("Error enumerating devices: ".length) })
            : error.startsWith("Upload failed: ")
              ? t("batch2_15.audio.errors.uploadFailed", { error: error.slice("Upload failed: ".length) })
              : error
    : null;

  return (
    <Box className="waverecorder nt-web-wave-recorder-9ae450-styles">
      <EditorButton
        onClick={handleRecord}
        className={`record-button nodrag ${isRecording ? " recording" : ""}`}
        variant="text"
        density="compact"
        loading={isLoading}
      >
        {isRecording ? t("batch2_15.audio.stop") : t("batch2_15.audio.record")}
      </EditorButton>

      <EditorButton
        className="nodrag device-button"
        onClick={toggleDeviceListVisibility}
        variant="text"
        density="compact"
        aria-label={t("batch2_15.audio.inputDevice")}
      >
        {isDeviceListVisible ? (
          <SettingsInputComponentIcon className="toggle-on" />
        ) : (
          <SettingsInputComponentIcon className="toggle-off" />
        )}
      </EditorButton>
      {translatedError && <div className="error" role="alert">{translatedError}</div>}

      {isDeviceListVisible && (
        <div className="audio-device-list" style={{ margin: theme.spacing(1.5) }}>
          {audioInputDevices.length > 0 ? (
            <>
              <Text
                size="smaller"
                sx={{ color: "var(--palette-grey-100)" }} className="nt-web-wave-recorder-9ae450-sx-1"
              >
                {t("batch2_15.audio.inputDevice")}
              </Text>
              <div
                className={`device-select${
                  isRecording || isLoading ? " disabled" : ""
                }`}
              >
                <Select
                  options={deviceOptions}
                  value={selectedInputDeviceId}
                  onChange={handleInputDeviceChange}
                  placeholder={t("batch2_15.audio.systemDefaultInput")}
                  label={t("batch2_15.audio.inputDevice")}
                  tabIndex={isRecording || isLoading ? -1 : 0}
                />
              </div>
            </>
          ) : (
            <Text
              size="small"
              sx={{ color: "var(--palette-grey-900)" }} className="nt-web-wave-recorder-9ae450-sx-2"
            >
              {t("batch2_15.audio.errors.noAudioInputDevices")}
            </Text>
          )}
        </div>
      )}

      <div ref={micRef}></div>
    </Box>
  );
};

export default WaveRecorder;
