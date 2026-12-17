import type { ModuleConfig } from "../types.js";

export const config: ModuleConfig = {
  configs: {
    "bytedance/seed-audio-1.5/video-dubbing": {
      className: "SeedAudio15VideoDubbing",
      docstring:
        "Seed Audio 1.5 generates a replacement audio performance aligned to a reference video from its complete spoken text.",
      tags: [
        "video-to-audio",
        "bytedance",
        "audio",
        "dubbing",
        "voice-over",
        "speech"
      ]
    },

    "mureka/v9.5/generate/soundtrack": {
      className: "MurekaV95GenerateSoundtrack",
      docstring:
        "Generates soundtracks from an uploaded image or video, with optional style and mood guidance, audio-range selection, and multiple variations.",
      tags: [
        "video-to-audio",
        "mureka",
        "music",
        "soundtrack",
        "imagetoaudio",
        "videotoaudio"
      ]
    },

    "fal-ai/mmaudio-v2": {
      className: "MmaudioV2",
      docstring:
        "MMAudio generates synchronized audio for a video, guided by an optional text prompt.",
      tags: ["audio", "generation", "video-to-audio", "sound", "foley"]
    },

    "fal-ai/controlfoley": {
      className: "ControlFoley",
      docstring:
        "ControlFoley generates controllable Foley sound effects synchronized to a video.",
      tags: ["audio", "generation", "video-to-audio", "sound", "foley"]
    },

    "mirelo-ai/sfx2.0/video-to-audio": {
      className: "Sfx20VideoToAudio",
      docstring: "Mirelo SFX 2.0 generates sound effects that match a video.",
      tags: ["audio", "video-to-audio", "sound-effects", "mirelo-ai"]
    },

    "fal-ai/sam-audio/visual-separate": {
      className: "SamAudioVisualSeparate",
      docstring:
        "Audio separation with SAM Audio. Isolate any sound using natural language—professional-grade audio editing made simple for creators, researchers, and accessibility applications.",
      tags: ["audio", "extraction", "video-to-audio", "processing"],
      useCases: [
        "Audio extraction from video",
        "Sound separation",
        "Video audio analysis",
        "Music extraction",
        "Sound effect isolation"
      ]
    },
    "mirelo-ai/sfx-v1.5/video-to-audio": {
      className: "MireloAiSfxV15VideoToAudio",
      docstring:
        "Generate synced sounds for any video, and return the new sound track (like MMAudio)",
      tags: ["audio", "extraction", "video-to-audio", "processing"],
      useCases: [
        "Audio extraction from video",
        "Sound separation",
        "Video audio analysis",
        "Music extraction",
        "Sound effect isolation"
      ]
    },
    "fal-ai/kling-video/video-to-audio": {
      className: "KlingVideoVideoToAudio",
      docstring: "Generate audio from input videos using Kling",
      tags: ["audio", "extraction", "video-to-audio", "processing"],
      useCases: [
        "Audio extraction from video",
        "Sound separation",
        "Video audio analysis",
        "Music extraction",
        "Sound effect isolation"
      ]
    },
    "mirelo-ai/sfx-v1/video-to-audio": {
      className: "MireloAiSfxV1VideoToAudio",
      docstring:
        "Generate synced sounds for any video, and return the new sound track (like MMAudio)",
      tags: ["audio", "extraction", "video-to-audio", "processing"],
      useCases: [
        "Audio extraction from video",
        "Sound separation",
        "Video audio analysis",
        "Music extraction",
        "Sound effect isolation"
      ]
    },
    "sonilo/v1.1/video-to-music": {
      className: "SoniloV11VideoToMusic",
      docstring:
        "Analyzes your video’s pacing, mood, and timing to generate a frame-synced, licensed, commercial-use-safe soundtrack in seconds.",
      tags: ["extraction", "video-to-audio", "audio", "sonilo", "music"],
      useCases: [
        "Automated content generation",
        "Creative workflows",
        "Batch processing",
        "Professional applications",
        "Rapid prototyping"
      ]
    },
    "sonilo/v1.1/video-to-sound-effects": {
      className: "SoniloV11VideoToSoundEffects",
      docstring:
        "Analyzes a video and generates synchronized, royalty-free sound effects timed to visible actions. Returns the generated sound-effects audio track for commercial use.",
      tags: [
        "extraction",
        "video-to-audio",
        "audio",
        "sonilo",
        "sound",
        "effects"
      ],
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
