import { type Dispatch, type MutableRefObject, type SetStateAction, useEffect, useRef, useState, useCallback } from "react";
import { useAssetUpload } from "../../serverState/useAssetUpload";
import { Asset } from "../../stores/ApiTypes";

export type VideoRecorderProps = {
  onChange: (asset: Asset) => void;
  /**
   * Stamped on the uploaded asset. Optional because a published mini app has
   * no graph editor around it — the recorder works without one.
   */
  workflowId?: string;
};

export type VideoDevice = {
  deviceId: string;
  label: string;
};

interface VideoRecorderReturn {
  error: string | null;
  setError: Dispatch<SetStateAction<string | null>>;
  videoRef: MutableRefObject<HTMLVideoElement | null>;
  handleRecord: () => void;
  isRecording: boolean;
  isPreviewing: boolean;
  isLoading: boolean;
  startPreview: () => Promise<void>;
  stopStream: () => void;
  videoInputDevices: VideoDevice[];
  audioInputDevices: VideoDevice[];
  isDeviceListVisible: boolean;
  toggleDeviceListVisibility: () => void;
  selectedVideoDeviceId: string;
  selectedAudioDeviceId: string;
  handleVideoDeviceChange: (deviceId: string) => void;
  handleAudioDeviceChange: (deviceId: string) => void;
}

export function useVideoRecorder({
  onChange,
  workflowId
}: VideoRecorderProps): Readonly<VideoRecorderReturn> {
  const uploadAsset = useAssetUpload((state) => state.uploadAsset);
  const videoRef = useRef<HTMLVideoElement | null>(null);
  const mediaRecorderRef = useRef<MediaRecorder | null>(null);
  const streamRef = useRef<MediaStream | null>(null);
  const abortControllerRef = useRef<AbortController | null>(null);
  const chunksRef = useRef<Blob[]>([]);

  const [isRecording, setIsRecording] = useState<boolean>(false);
  const [isPreviewing, setIsPreviewing] = useState<boolean>(false);
  const [isLoading, setIsLoading] = useState<boolean>(false);
  const [error, setError] = useState<string | null>(null);
  const [videoInputDevices, setVideoInputDevices] = useState<VideoDevice[]>([]);
  const [audioInputDevices, setAudioInputDevices] = useState<VideoDevice[]>([]);
  const [selectedVideoDeviceId, setSelectedVideoDeviceId] =
    useState<string>("");
  const [selectedAudioDeviceId, setSelectedAudioDeviceId] =
    useState<string>("");

  const fetchDevices = useCallback(() => {
    if (!navigator.mediaDevices) {
      setError("No media devices available");
      return;
    }
    console.info("Fetching video/audio devices");
    if (abortControllerRef.current) {
      abortControllerRef.current.abort();
    }
    const abortCtrl = new AbortController();
    abortControllerRef.current = abortCtrl;

    navigator.mediaDevices
      .getUserMedia({ video: true, audio: true })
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
        if (abortCtrl.signal.aborted) {
          return;
        }
        if (!devices) {
          setError("No devices found");
          return;
        }
        const videoInputs = devices.filter(
          (device) => device.kind === "videoinput"
        );
        const audioInputs = devices.filter(
          (device) => device.kind === "audioinput"
        );

        const mappedVideoInputs = videoInputs.map((device, index) => {
          const normalizedDeviceId =
            device.deviceId === "default" ? "" : device.deviceId;
          const fallbackLabel =
            device.label ||
            (device.deviceId === "default"
              ? "System default camera"
              : `Camera ${index + 1}`);
          return {
            deviceId: normalizedDeviceId,
            label: fallbackLabel
          };
        });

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

        const uniqueVideoInputs = mappedVideoInputs.filter(
          (device, index, self) =>
            index ===
            self.findIndex(
              (candidate) => candidate.deviceId === device.deviceId
            )
        );

        const uniqueAudioInputs = mappedAudioInputs.filter(
          (device, index, self) =>
            index ===
            self.findIndex(
              (candidate) => candidate.deviceId === device.deviceId
            )
        );

        setVideoInputDevices(uniqueVideoInputs);
        setAudioInputDevices(uniqueAudioInputs);

        setSelectedVideoDeviceId((currentSelection) => {
          if (
            uniqueVideoInputs.some(
              (device) => device.deviceId === currentSelection
            )
          ) {
            return currentSelection;
          }
          if (
            uniqueVideoInputs.some((device) => device.deviceId.length === 0)
          ) {
            return "";
          }
          return uniqueVideoInputs[0]?.deviceId ?? "";
        });

        setSelectedAudioDeviceId((currentSelection) => {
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

        if (videoInputs.length === 0) {
          setTimeout(() => {
            setError("No video input devices found");
          }, 2000);
        }
      })
      .catch((fetchError) => {
        if (fetchError.name === "AbortError") {
          console.info("Fetch aborted");
        } else {
          setError(`Error enumerating devices: ${fetchError.message}`);
        }
      });
  }, []);

  const stopStream = useCallback(() => {
    if (streamRef.current) {
      streamRef.current.getTracks().forEach((track) => track.stop());
      streamRef.current = null;
    }
    if (videoRef.current) {
      videoRef.current.srcObject = null;
    }
    setIsPreviewing(false);
  }, []);

  const startPreview = useCallback(async () => {
    setIsLoading(true);
    setError(null);

    try {
      const constraints: MediaStreamConstraints = {
        video: selectedVideoDeviceId
          ? { deviceId: { exact: selectedVideoDeviceId } }
          : true,
        audio: selectedAudioDeviceId
          ? { deviceId: { exact: selectedAudioDeviceId } }
          : true
      };

      const stream = await navigator.mediaDevices.getUserMedia(constraints);
      streamRef.current = stream;

      if (videoRef.current) {
        videoRef.current.srcObject = stream;
        videoRef.current.muted = true;
        await videoRef.current.play();
      }

      setIsPreviewing(true);
      setIsLoading(false);
    } catch (previewError) {
      const errorMessage =
        previewError instanceof Error
          ? previewError.message
          : "Failed to start preview";
      setError(errorMessage);
      setIsLoading(false);
    }
  }, [selectedVideoDeviceId, selectedAudioDeviceId]);

  const handleRecord = useCallback(() => {
    if (mediaRecorderRef.current && isRecording) {
      mediaRecorderRef.current.stop();
      setIsRecording(false);
      return;
    }

    if (!streamRef.current) {
      setError("No video stream available. Start preview first.");
      return;
    }

    setIsLoading(true);
    setError(null);
    chunksRef.current = [];

    try {
      // Let the browser choose its recording container and codecs (MP4 on Safari).
      const mediaRecorder = new MediaRecorder(streamRef.current);

      mediaRecorder.ondataavailable = (event) => {
        if (event.data.size > 0) {
          chunksRef.current.push(event.data);
        }
      };

      mediaRecorder.onstop = () => {
        const actualMimeType = mediaRecorder.mimeType;
        const fileExtension = actualMimeType.split(";")[0].split("/")[1] || "webm";
        const blob = new Blob(chunksRef.current, {
          type: actualMimeType
        });
        const file = new File([blob], `recording.${fileExtension}`, {
          type: actualMimeType
        });

        uploadAsset({
          file,
          workflow_id: workflowId,
          onCompleted: (asset: Asset) => {
            onChange(asset);
            stopStream();
          },
          onFailed: (uploadError) => setError(`Upload failed: ${uploadError}`)
        });

        chunksRef.current = [];
      };

      mediaRecorderRef.current = mediaRecorder;
      mediaRecorder.start();
      setIsRecording(true);
      setIsLoading(false);
    } catch (recordError) {
      const errorMessage =
        recordError instanceof Error
          ? recordError.message
          : "Failed to start recording";
      setError(errorMessage);
      setIsLoading(false);
    }
  }, [
    isRecording,
    onChange,
    uploadAsset,
    workflowId,
    stopStream
  ]);

  useEffect(() => {
    fetchDevices();

    return () => {
      if (mediaRecorderRef.current) {
        mediaRecorderRef.current.onstop = null;
        mediaRecorderRef.current.ondataavailable = null;
        if (mediaRecorderRef.current.state === "recording") {
          mediaRecorderRef.current.stop();
        }
      }
      stopStream();
      if (abortControllerRef.current) {
        abortControllerRef.current.abort();
        abortControllerRef.current = null;
      }
    };
  }, [fetchDevices, stopStream]);

  const [isDeviceListVisible, setIsDeviceListVisible] =
    useState<boolean>(false);

  const toggleDeviceListVisibility = useCallback(() => {
    setIsDeviceListVisible((prevState) => {
      const next = !prevState;
      if (next) {
        fetchDevices();
      }
      return next;
    });
  }, [fetchDevices]);

  const handleVideoDeviceChange = useCallback((deviceId: string) => {
    setSelectedVideoDeviceId(deviceId);
  }, []);

  const handleAudioDeviceChange = useCallback((deviceId: string) => {
    setSelectedAudioDeviceId(deviceId);
  }, []);

  return {
    error,
    setError,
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
  };
}
