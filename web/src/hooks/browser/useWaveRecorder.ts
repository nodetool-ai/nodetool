import { type Dispatch, type MutableRefObject, type SetStateAction, useEffect, useRef, useState, useCallback } from "react";
import WaveSurfer from "wavesurfer.js";
import RecordPlugin from "wavesurfer.js/dist/plugins/record";
import { useAssetUpload } from "../../serverState/useAssetUpload";
import { Asset } from "../../stores/ApiTypes";

export type WaveRecorderProps = {
  onChange: (asset: Asset) => void;
  /**
   * Stamped on the uploaded asset. Optional because a published mini app has
   * no graph editor around it — the recorder works without one.
   */
  workflowId?: string;
};

export type AudioDevice = {
  deviceId: string;
  label: string;
};

interface WaveRecorderReturn {
  error: string | null;
  setError: Dispatch<SetStateAction<string | null>>;
  micRef: MutableRefObject<HTMLDivElement | null>;
  handleRecord: () => void;
  isRecording: boolean;
  isLoading: boolean;
  audioInputDevices: AudioDevice[];
  audioOutputDevices: string[];
  isDeviceListVisible: boolean;
  toggleDeviceListVisibility: () => void;
  selectedInputDeviceId: string;
  handleInputDeviceChange: (deviceId: string) => void;
}

export function useWaveRecorder({
  onChange,
  workflowId
}: WaveRecorderProps): Readonly<WaveRecorderReturn> {
  const uploadAsset = useAssetUpload((state) => state.uploadAsset);
  const micRef = useRef<HTMLDivElement | null>(null);
  const waveSurferRef = useRef<WaveSurfer | null>(null);
  const recordRef = useRef<RecordPlugin | null>(null);
  const abortControllerRef = useRef<AbortController | null>(null);

  const [isRecording, setIsRecording] = useState<boolean>(false);
  const [isLoading, setIsLoading] = useState<boolean>(false);
  const [error, setError] = useState<string | null>(null);
  const [audioInputDevices, setAudioInputDevices] = useState<AudioDevice[]>([]);
  const [audioOutputDevices, setAudioOutputDevices] = useState<string[]>([]);
  const [selectedInputDeviceId, setSelectedInputDeviceId] =
    useState<string>("");

  const fetchAudioDeviceNames = useCallback(() => {
    if (!navigator.mediaDevices) {
      setError("No media devices available");
      return;
    }
    console.info("Fetching audio devices");
    const abortCtrl = new AbortController();
    abortControllerRef.current = abortCtrl;

    navigator.mediaDevices
      .getUserMedia({ audio: true })
      .then((stream) => {
        if (abortCtrl.signal.aborted) {
          stream.getTracks().forEach((track) => track.stop());
          return;
        }
        stream.getTracks().forEach((track) => track.stop());
        setError(null);
        return navigator.mediaDevices.enumerateDevices();
      })
      .then((devices) => {
        if (!devices) {
          setError("No devices found");
          return;
        }
        const audioInputs = devices.filter(
          (device) => device.kind === "audioinput"
        );
        const audioOutputs = devices.filter(
          (device) => device.kind === "audiooutput"
        );

        const audioOutputLabels = audioOutputs.map(
          (device) => device.label || device.deviceId
        );

        const mappedAudioInputs = audioInputs.map((device, index) => {
          const normalizedDeviceId =
            device.deviceId === "default" ? "" : device.deviceId;
          const fallbackLabel =
            device.label ||
            (device.deviceId === "default"
              ? "System default input"
              : `Microphone ${index + 1}`);
          return {
            deviceId: normalizedDeviceId,
            label: fallbackLabel
          };
        });

        const uniqueAudioInputs = mappedAudioInputs.filter(
          (device, index, self) =>
            index ===
            self.findIndex(
              (candidate) => candidate.deviceId === device.deviceId
            )
        );

        setAudioInputDevices(uniqueAudioInputs);
        setAudioOutputDevices(audioOutputLabels);
        setSelectedInputDeviceId((currentSelection) => {
          if (
            uniqueAudioInputs.some(
              (device) => device.deviceId === currentSelection
            )
          ) {
            return currentSelection;
          }
          if (
            uniqueAudioInputs.some((device) => device.deviceId.length === 0)
          ) {
            return "";
          }
          return uniqueAudioInputs[0]?.deviceId ?? "";
        });
        if (audioInputs.length === 0) {
          setTimeout(() => {
            setError("No audio input devices found");
          }, 2000);
        }
      })
      .catch((error) => {
        if (error.name === "AbortError") {
          console.info("Fetch aborted");
        } else {
          setError(`Error enumerating devices: ${error.message}`);
        }
      });
  }, []);

  const handleRecord = useCallback(() => {
    if (recordRef.current) {
      if (recordRef.current.isRecording()) {
        recordRef.current.stopRecording();
        setIsRecording(false);
        return;
      }

      setIsLoading(true);
      setError(null);

      recordRef.current
        .startRecording(
          selectedInputDeviceId
            ? { deviceId: { exact: selectedInputDeviceId } }
            : undefined
        )
        .then(() => {
          setIsRecording(true);
          setIsLoading(false);
        })
        .catch((error: Error) => {
          setError(error.message);
          setIsLoading(false);
        });
    }
  }, [selectedInputDeviceId]);

  useEffect(() => {
    fetchAudioDeviceNames();

    return () => {
      if (recordRef.current) {
        recordRef.current.unAll();
        recordRef.current = null;
      }
      if (waveSurferRef.current) {
        waveSurferRef.current.destroy();
        waveSurferRef.current = null;
      }
      if (abortControllerRef.current) {
        abortControllerRef.current.abort();
        abortControllerRef.current = null;
      }
    };
  }, [fetchAudioDeviceNames]);

  useEffect(() => {
    if (micRef.current && waveSurferRef.current === null) {
      // RecordPlugin selects a MIME type supported by the current browser.
      const recordPlugin = RecordPlugin.create();
      recordRef.current = recordPlugin;

      waveSurferRef.current = WaveSurfer.create({
        container: micRef.current,
        waveColor: "#333",
        progressColor: "#111",
        height: 30,
        plugins: [recordPlugin]
      });

      recordRef.current.on("record-end", (blob: Blob) => {
        const extension = blob.type.split(";")[0].split("/")[1] || "webm";
        const file = new File([blob], `recording.${extension}`, { type: blob.type });
        uploadAsset({
          file,
          workflow_id: workflowId,
          onCompleted: (asset: Asset) => {
            onChange(asset);
          },
          onFailed: (error) => setError(`Upload failed: ${error}`)
        });
      });
    }
  }, [onChange, uploadAsset, workflowId]);

  const [isDeviceListVisible, setIsDeviceListVisible] =
    useState<boolean>(false);

  const toggleDeviceListVisibility = useCallback(() => {
    setIsDeviceListVisible((prevState) => !prevState);
    fetchAudioDeviceNames();
  }, [fetchAudioDeviceNames]);

  const handleInputDeviceChange = useCallback((deviceId: string) => {
    setSelectedInputDeviceId(deviceId);
  }, []);

  return {
    error,
    setError,
    micRef,
    handleRecord,
    isRecording,
    isLoading,
    audioInputDevices,
    audioOutputDevices,
    isDeviceListVisible,
    toggleDeviceListVisibility,
    selectedInputDeviceId,
    handleInputDeviceChange
  };
}
