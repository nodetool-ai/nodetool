/**
 * Tests for useWaveRecorder hook
 */

import { renderHook, act, waitFor } from "@testing-library/react";
import RecordPlugin from "wavesurfer.js/dist/plugins/record";
import { useWaveRecorder } from "../useWaveRecorder";

// The hook takes the workflow id as a prop, so no NodeProvider is mocked or
// mounted anywhere in this suite — a published mini app has neither.
const mockUploadAsset = jest.fn();
const mockRecordHandlers = new Map<string, (blob: Blob) => void>();

jest.mock("../../../serverState/useAssetUpload", () => ({
  useAssetUpload: (selector?: (state: { uploadAsset: typeof mockUploadAsset }) => unknown) => {
    const state = { uploadAsset: mockUploadAsset };
    return selector ? selector(state) : state;
  }
}));

// `__esModule` matters: without it the default-import interop hands the hook
// the whole module object and `RecordPlugin.create` is undefined.
jest.mock("wavesurfer.js", () => ({
  __esModule: true,
  default: {
    create: jest.fn(() => ({
      on: jest.fn(),
      destroy: jest.fn()
    }))
  }
}));

jest.mock("wavesurfer.js/dist/plugins/record", () => ({
  __esModule: true,
  default: {
    create: jest.fn(() => ({
      on: jest.fn((event: string, handler: (blob: Blob) => void) => {
        mockRecordHandlers.set(event, handler);
      }),
      unAll: jest.fn(),
      isRecording: jest.fn(() => false),
      startRecording: jest.fn(() => Promise.resolve()),
      stopRecording: jest.fn()
    }))
  }
}));


describe("useWaveRecorder", () => {
  let mockOnChange: jest.Mock;

  beforeEach(() => {
    mockOnChange = jest.fn();
    mockRecordHandlers.clear();
    jest.clearAllMocks();
    
    // Mock navigator.mediaDevices
    Object.defineProperty(navigator, "mediaDevices", {
      writable: true,
      value: {
        getUserMedia: jest.fn(() =>
          Promise.resolve({
            getTracks: () => [{ stop: jest.fn() }]
          })
        ),
        enumerateDevices: jest.fn(() =>
          Promise.resolve([
            { deviceId: "default", kind: "audioinput", label: "Default" },
            { deviceId: "device1", kind: "audioinput", label: "Microphone 1" },
            { deviceId: "device2", kind: "audiooutput", label: "Speakers" }
          ])
        )
      }
    });
  });

  afterEach(() => {
    jest.restoreAllMocks();
  });

  describe("Initialization", () => {
    it("should initialize with default state", () => {
      const { result } = renderHook(() => useWaveRecorder({ onChange: mockOnChange }));

      expect(result.current.isRecording).toBe(false);
      expect(result.current.isLoading).toBe(false);
      expect(result.current.error).toBeNull();
      expect(result.current.isDeviceListVisible).toBe(false);
    });

    it("should return micRef", () => {
      const { result } = renderHook(() => useWaveRecorder({ onChange: mockOnChange }));

      expect(result.current.micRef).toBeDefined();
      expect(result.current.micRef.current).toBeNull();
    });

    it("should fetch audio devices on mount", async () => {
      const { result } = renderHook(() => useWaveRecorder({ onChange: mockOnChange }));

      await waitFor(() => {
        expect(result.current.audioInputDevices.length).toBeGreaterThan(0);
      });
    });
  });

  describe("Device Enumeration", () => {
    it("should enumerate audio input devices", async () => {
      const { result } = renderHook(() => useWaveRecorder({ onChange: mockOnChange }));

      await waitFor(() => {
        expect(result.current.audioInputDevices.length).toBeGreaterThan(0);
      });
    });

    it("should handle devices without labels", async () => {
      Object.defineProperty(navigator, "mediaDevices", {
        writable: true,
        value: {
          getUserMedia: jest.fn(() =>
            Promise.resolve({
              getTracks: () => [{ stop: jest.fn() }]
            })
          ),
          enumerateDevices: jest.fn(() =>
            Promise.resolve([
              { deviceId: "device1", kind: "audioinput", label: "" },
              { deviceId: "default", kind: "audioinput", label: "" }
            ])
          )
        }
      });

      const { result } = renderHook(() => useWaveRecorder({ onChange: mockOnChange }));

      await waitFor(() => {
        expect(result.current.audioInputDevices.length).toBeGreaterThan(0);
      });
    });

    it("should set error when no media devices available", async () => {
      Object.defineProperty(navigator, "mediaDevices", {
        writable: true,
        value: undefined
      });

      const { result } = renderHook(() => useWaveRecorder({ onChange: mockOnChange }));

      await waitFor(() => {
        expect(result.current.error).toBe("No media devices available");
      });
    });

    it("should set error when device enumeration fails", async () => {
      Object.defineProperty(navigator, "mediaDevices", {
        writable: true,
        value: {
          getUserMedia: jest.fn(() => Promise.reject(new Error("Permission denied"))),
          enumerateDevices: jest.fn(() => Promise.reject(new Error("Enumeration failed")))
        }
      });

      const { result } = renderHook(() => useWaveRecorder({ onChange: mockOnChange }));

      await waitFor(() => {
        expect(result.current.error).toContain("Error enumerating devices");
      });
    });

    it("should set error when no audio input devices found", async () => {
      Object.defineProperty(navigator, "mediaDevices", {
        writable: true,
        value: {
          getUserMedia: jest.fn(() =>
            Promise.resolve({
              getTracks: () => [{ stop: jest.fn() }]
            })
          ),
          enumerateDevices: jest.fn(() =>
            Promise.resolve([
              { deviceId: "speaker1", kind: "audiooutput", label: "Speakers" }
            ])
          )
        }
      });

      const { result } = renderHook(() => useWaveRecorder({ onChange: mockOnChange }));

      await waitFor(() => {
        expect(result.current.error).toBe("No audio input devices found");
      }, { timeout: 3000 });
    });
  });

  describe("Device Selection", () => {
    it("should select first available device by default", async () => {
      const { result } = renderHook(() => useWaveRecorder({ onChange: mockOnChange }));

      await waitFor(() => {
        expect(result.current.selectedInputDeviceId).toBeDefined();
      });
    });

    it("should handle device selection change", async () => {
      const { result } = renderHook(() => useWaveRecorder({ onChange: mockOnChange }));

      await waitFor(() => {
        expect(result.current.audioInputDevices.length).toBeGreaterThan(0);
      });

      act(() => {
        result.current.handleInputDeviceChange("device1");
      });

      expect(result.current.selectedInputDeviceId).toBe("device1");
    });
  });

  describe("Device List Visibility", () => {
    it("should toggle device list visibility", async () => {
      const { result } = renderHook(() => useWaveRecorder({ onChange: mockOnChange }));

      expect(result.current.isDeviceListVisible).toBe(false);

      act(() => {
        result.current.toggleDeviceListVisibility();
      });

      expect(result.current.isDeviceListVisible).toBe(true);

      act(() => {
        result.current.toggleDeviceListVisibility();
      });

      expect(result.current.isDeviceListVisible).toBe(false);
    });
  });

  describe("Recording", () => {
    it("should have handleRecord function", () => {
      const { result } = renderHook(() => useWaveRecorder({ onChange: mockOnChange }));

      expect(result.current.handleRecord).toBeDefined();
      expect(result.current.handleRecord).toEqual(expect.any(Function));
    });

    it("should not crash when handleRecord is called without WaveSurfer initialized", () => {
      const { result } = renderHook(() => useWaveRecorder({ onChange: mockOnChange }));

      expect(() => {
        act(() => {
          result.current.handleRecord();
        });
      }).not.toThrow();
    });
  });

  describe("Error Handling", () => {
    it("should allow setting error manually", async () => {
      const { result } = renderHook(() => useWaveRecorder({ onChange: mockOnChange }));

      act(() => {
        result.current.setError("Test error");
      });

      expect(result.current.error).toBe("Test error");
    });

    it("should clear error when device enumeration succeeds", async () => {
      Object.defineProperty(navigator, "mediaDevices", {
        writable: true,
        value: {
          getUserMedia: jest.fn(() =>
            Promise.resolve({
              getTracks: () => [{ stop: jest.fn() }]
            })
          ),
          enumerateDevices: jest.fn(() =>
            Promise.resolve([
              { deviceId: "default", kind: "audioinput", label: "Default" }
            ])
          )
        }
      });

      const { result } = renderHook(() => useWaveRecorder({ onChange: mockOnChange }));

      // Set an error first
      act(() => {
        result.current.setError("Previous error");
      });

      // Trigger device list toggle which re-fetches devices
      act(() => {
        result.current.toggleDeviceListVisibility();
      });

      await waitFor(() => {
        expect(result.current.error).not.toBe("Previous error");
      });
    });
  });

  describe("Asset attribution", () => {
    /** Mounts the waveform, which only happens once the container ref is set. */
    const mountRecorder = (workflowId?: string) => {
      const { result, rerender } = renderHook(
        ({ onChange }: { onChange: () => void }) =>
          useWaveRecorder({ onChange, workflowId }),
        { initialProps: { onChange: mockOnChange } }
      );
      act(() => {
        result.current.micRef.current = document.createElement("div");
      });
      // A new onChange re-runs the effect that creates the recorder, now that
      // the container exists.
      rerender({ onChange: jest.fn() });
      return result;
    };

    it("lets the recorder choose a supported format and preserves MP4 output", () => {
      mountRecorder();
      const options = jest.mocked(RecordPlugin.create).mock.calls[0]?.[0];
      expect(options?.mimeType).toBeUndefined();
      act(() => {
        mockRecordHandlers.get("record-end")?.(new Blob(["audio"], { type: "audio/mp4;codecs=mp4a.40.2" }));
      });
      const file: File = mockUploadAsset.mock.calls[0][0].file;
      expect(file.name).toBe("recording.mp4");
      expect(file.type).toBe("audio/mp4;codecs=mp4a.40.2");
    });

    it("stamps the given workflow id on the uploaded recording", () => {
      mountRecorder("wf-77");

      act(() => {
        mockRecordHandlers.get("record-end")?.(new Blob(["x"]));
      });

      expect(mockUploadAsset).toHaveBeenCalledWith(
        expect.objectContaining({ workflow_id: "wf-77" })
      );
    });

    it("uploads without a workflow id when the app has none", () => {
      mountRecorder();

      act(() => {
        mockRecordHandlers.get("record-end")?.(new Blob(["x"]));
      });

      expect(mockUploadAsset).toHaveBeenCalledWith(
        expect.objectContaining({ workflow_id: undefined })
      );
    });
  });

  describe("Cleanup", () => {
    it("should cleanup on unmount", () => {
      const { unmount } = renderHook(() => useWaveRecorder({ onChange: mockOnChange }));

      expect(() => {
        unmount();
      }).not.toThrow();
    });
  });
});
