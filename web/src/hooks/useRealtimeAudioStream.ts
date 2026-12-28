import { useCallback, useEffect, useRef, useState } from "react";
import { useInputStream } from "./useInputStream";
import { useWebsocketRunner } from "../stores/WorkflowRunner";

/** Stable ref wrapper — avoids effect restarts when callback identity changes. */
function useStableCallback<T extends (...args: never[]) => void>(fn: T): T {
  const ref = useRef(fn);
  ref.current = fn;
  return useCallback(
    // SAFETY: the wrapper forwards its arguments unchanged, so it has the
    // parameters and the `void` result that `T` declares.
    ((...args: Parameters<T>) => ref.current(...args)) as T,
    []
  );
}

type UseRealtimeAudioStream = {
  isStreaming: boolean;
  start: () => void;
  stop: () => void;
  toggle: () => void;
  stream: MediaStream | null;
  version: number;
};

/**
 * Captures microphone audio, converts it to PCM16LE, and streams chunks to a
 * workflow input node during execution. Used by realtime voice agents.
 */
export const useRealtimeAudioStream = (
  inputNodeName?: string,
  sampleRate: number = 24000
): UseRealtimeAudioStream => {
  const [isStreaming, setIsStreaming] = useState(false);
  const mediaRecorderRef = useRef<MediaRecorder | null>(null);
  const audioContextRef = useRef<AudioContext | null>(null);
  const sourceNodeRef = useRef<MediaStreamAudioSourceNode | null>(null);
  const processorNodeRef = useRef<ScriptProcessorNode | null>(null);
  const audioStreamRef = useRef<MediaStream | null>(null);
  const acquisitionGenRef = useRef(0);
  const [version, setVersion] = useState(0);

  const { send: rawSend, end: rawEnd } = useInputStream(inputNodeName || "");
  const send = useStableCallback(rawSend);
  const end = useStableCallback(rawEnd);
  const runnerState = useWebsocketRunner((s) => s.state);

  const stop = useCallback(() => {
    acquisitionGenRef.current += 1;
    setIsStreaming(false);
    try {
      mediaRecorderRef.current?.stop();
    } catch {
      // noop
    }
    mediaRecorderRef.current = null;
    try {
      processorNodeRef.current?.disconnect();
      sourceNodeRef.current?.disconnect();
    } catch {
      // noop
    }
    processorNodeRef.current = null;
    sourceNodeRef.current = null;
    try {
      audioContextRef.current?.close();
    } catch {
      // noop
    }
    audioContextRef.current = null;
    if (audioStreamRef.current) {
      audioStreamRef.current.getTracks().forEach((t) => t.stop());
    }
    audioStreamRef.current = null;
    // signal end-of-stream
    try {
      send(
        { type: "chunk", content: "", done: true, content_type: "audio" },
        "chunk"
      );
      end("chunk");
    } catch {
      // noop
    }
    setVersion((v) => v + 1);
  }, [send, end]);

  const start = useCallback(() => {
    setIsStreaming(true);
  }, []);

  const toggle = useCallback(() => {
    setIsStreaming((s) => !s);
  }, []);

  useEffect(() => {
    if (!isStreaming) {
      return;
    }
    let cancelled = false;
    const generation = ++acquisitionGenRef.current;
    let activeStream: MediaStream | null = null;
    let activeAudioContext: AudioContext | null = null;
    let activeSourceNode: MediaStreamAudioSourceNode | null = null;
    let activeProcessorNode: ScriptProcessorNode | null = null;

    navigator.mediaDevices
      .getUserMedia({
        audio: {
          channelCount: 1,
          sampleRate: sampleRate
        }
      })
      .then((stream) => {
        if (cancelled || acquisitionGenRef.current !== generation) {
          stream.getTracks().forEach((t) => t.stop());
          return;
        }
        activeStream = stream;
        audioStreamRef.current = stream;
        setVersion((v) => v + 1);

        type WebkitAudioWindow = Window & { webkitAudioContext?: typeof AudioContext };
        // SAFETY: Safari before 14.1 exposes the constructor only as
        // `webkitAudioContext`, which `lib.dom` does not declare.
        const AudioContextCtor: typeof AudioContext =
          window.AudioContext || (window as WebkitAudioWindow).webkitAudioContext!;
        const audioContext: AudioContext = new AudioContextCtor({
          sampleRate: sampleRate
        });
        activeAudioContext = audioContext;
        audioContextRef.current = audioContext;

        const sourceNode = audioContext.createMediaStreamSource(stream);
        activeSourceNode = sourceNode;
        sourceNodeRef.current = sourceNode;

        const bufferSize = 4096;
        const processor = audioContext.createScriptProcessor(bufferSize, 1, 1);
        activeProcessorNode = processor;
        processorNodeRef.current = processor;

        processor.onaudioprocess = (event) => {
          if (cancelled || acquisitionGenRef.current !== generation) {
            return;
          }
          const input = event.inputBuffer.getChannelData(0);

          // Convert Float32 [-1,1] to PCM16LE
          const pcmBuffer = new ArrayBuffer(input.length * 2);
          const view = new DataView(pcmBuffer);
          for (let i = 0; i < input.length; i++) {
            const s = Math.max(-1, Math.min(1, input[i]));
            view.setInt16(i * 2, s < 0 ? s * 0x8000 : s * 0x7fff, true);
          }

          // Encode to base64 without FileReader to reduce overhead
          const bytes = new Uint8Array(pcmBuffer);
          let binary = "";
          for (let i = 0; i < bytes.byteLength; i++) {
            binary += String.fromCharCode(bytes[i]);
          }
          const base64 = btoa(binary);
          const duration_seconds = input.length / sampleRate;
          send(
            {
              type: "chunk",
              content: base64,
              done: false,
              content_type: "audio",
              content_metadata: {
                encoding: "pcm16le",
                sample_rate: sampleRate,
                channels: 1,
                format: "pcm16le",
                duration_seconds: duration_seconds
              }
            },
            "chunk"
          );
        };

        sourceNode.connect(processor);
        processor.connect(audioContext.destination);
      })
      .catch(() => {
        if (!cancelled && acquisitionGenRef.current === generation) {
          setIsStreaming(false);
        }
      });
    return () => {
      cancelled = true;
      if (acquisitionGenRef.current === generation) {
        acquisitionGenRef.current += 1;
      }
      try {
        mediaRecorderRef.current?.stop();
      } catch {
        // noop
      }
      mediaRecorderRef.current = null;
      try {
        activeProcessorNode?.disconnect();
        activeSourceNode?.disconnect();
      } catch {
        // noop
      }
      if (processorNodeRef.current === activeProcessorNode) {
        processorNodeRef.current = null;
      }
      if (sourceNodeRef.current === activeSourceNode) {
        sourceNodeRef.current = null;
      }
      if (activeStream) {
        activeStream.getTracks().forEach((t) => t.stop());
      }
      try {
        activeAudioContext?.close();
      } catch {
        // noop
      }
      if (audioContextRef.current === activeAudioContext) {
        audioContextRef.current = null;
      }
      if (audioStreamRef.current === activeStream) {
        audioStreamRef.current = null;
      }
      try {
        send(
          { type: "chunk", content: "", done: true, content_type: "audio" },
          "chunk"
        );
        end("chunk");
      } catch {
        // noop
      }
      setVersion((v) => v + 1);
    };
  }, [isStreaming, sampleRate, send, end]);

  // Stop streaming when workflow is cancelled or errors out.
  // Don't stop on "idle" — the mic should stay active so audio
  // flows once the user presses Run.
  const prevRunnerState = useRef(runnerState);
  useEffect(() => {
    const prev = prevRunnerState.current;
    prevRunnerState.current = runnerState;
    if (!isStreaming) return;
    // Only stop if we transitioned away from "running" to a terminal state
    if (
      prev === "running" &&
      (runnerState === "cancelled" || runnerState === "error")
    ) {
      stop();
    }
  }, [runnerState, isStreaming, stop]);

  return {
    isStreaming,
    start,
    stop,
    toggle,
    stream: audioStreamRef.current,
    version
  };
};
