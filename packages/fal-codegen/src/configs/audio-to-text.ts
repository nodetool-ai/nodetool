import type { ModuleConfig } from "../types.js";

export const config: ModuleConfig = {
  configs: {
    "mureka/api/song/describe": {
      className: "MurekaApiSongDescribe",
      docstring:
        "Analyzes a song from an audio URL and returns a written description, identified instruments, genres, and descriptive tags.",
      tags: [
        "audio-to-text",
        "mureka",
        "music",
        "audioanalysis",
        "musicdescription"
      ]
    },

    "mureka/api/song/recognize": {
      className: "MurekaApiSongRecognize",
      docstring:
        "Analyzes an uploaded song and returns its duration and recognized lyrics with timing information when available.",
      tags: [
        "audio-to-text",
        "mureka",
        "music",
        "lyricsrecognition",
        "timestamps"
      ]
    },

    "mureka/api/song/transcribe": {
      className: "MurekaApiSongTranscribe",
      docstring:
        "Transcribes generated or uploaded music into a downloadable archive that can include MusicXML, PDF sheet music, and timestamped lyrics.",
      tags: [
        "audio-to-text",
        "mureka",
        "music",
        "transcription",
        "sheetmusic",
        "musicxml"
      ]
    },

    "fal-ai/nemotron/asr/stream": {
      className: "NemotronAsrStream",
      docstring:
        "Use the fast speed and pin point accuracy of nemotron to transcribe your texts.",
      tags: ["speech", "recognition", "transcription", "audio-analysis"],
      useCases: [
        "Speech recognition",
        "Audio transcription",
        "Speaker diarization",
        "Voice activity detection",
        "Meeting transcription"
      ]
    },
    "fal-ai/nemotron/asr": {
      className: "NemotronAsr",
      docstring:
        "Use the fast speed and pin point accuracy of nemotron to transcribe your texts.",
      tags: ["speech", "recognition", "transcription", "audio-analysis"],
      useCases: [
        "Speech recognition",
        "Audio transcription",
        "Speaker diarization",
        "Voice activity detection",
        "Meeting transcription"
      ]
    },
    "fal-ai/silero-vad": {
      className: "SileroVad",
      docstring:
        "Detect speech presence and timestamps with accuracy and speed using the ultra-lightweight Silero VAD model",
      tags: ["speech", "recognition", "transcription", "audio-analysis"],
      useCases: [
        "Speech recognition",
        "Audio transcription",
        "Speaker diarization",
        "Voice activity detection",
        "Meeting transcription"
      ]
    },
    "nvidia/nemotron-3-nano-omni/audio": {
      className: "Nemotron3NanoOmniAudio",
      docstring: "Nvidia Nemotron 3 Nano Omni: audio understanding.",
      tags: ["audio-to-text", "nvidia", "nemotron"],
      useCases: [
        "Automated content generation",
        "Creative workflows",
        "Batch processing",
        "Professional applications",
        "Rapid prototyping"
      ]
    }
  }
};
