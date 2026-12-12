import type { ModuleConfig } from "../types.js";

export const config: ModuleConfig = {
  configs: {
    "alibaba/qwen-audio-3.1-tts/flash": {
      className: "QwenAudio31TtsFlash",
      docstring:
        "Generate natural multilingual speech from text with fast voice and language control using Qwen Audio 3.1 TTS Flash.",
      tags: ["text-to-speech", "alibaba"]
    },

    "alibaba/qwen-audio-3.1-tts/plus": {
      className: "QwenAudio31TtsPlus",
      docstring:
        "Generate natural multilingual speech from text with voice and language control using Qwen Audio 3.1 TTS Plus.",
      tags: ["text-to-speech", "alibaba"]
    },

    "heygen/heygen-voice": {
      className: "HeygenVoice",
      docstring: "HeyGen Voice converts text to natural speech.",
      tags: ["audio", "text-to-speech", "tts", "heygen"]
    },

    "heygen/heygen-voice/turbo": {
      className: "HeygenVoiceTurbo",
      docstring:
        "HeyGen Voice Turbo converts text to speech with lower latency.",
      tags: ["audio", "text-to-speech", "tts", "heygen", "turbo"]
    },

    "elevenlabs/tts/eleven-v4": {
      className: "ElevenlabsTtsElevenV4",
      docstring:
        "Eleven v4 from ElevenLabs generates expressive speech with audio tags, voice stability and similarity controls, and IPA pronunciation.",
      tags: ["audio", "tts", "text-to-speech", "elevenlabs", "voice"],
      useCases: [
        "Narrate videos and audiobooks",
        "Direct delivery with audio tags",
        "Control pronunciation with IPA",
        "Generate voiceovers in many languages",
        "Produce expressive character dialogue"
      ]
    },

    "elevenlabs/tts/eleven-v4-turbo": {
      className: "ElevenlabsTtsElevenV4Turbo",
      docstring:
        "Eleven v4 Turbo from ElevenLabs generates speech faster with audio tags, voice stability and similarity controls, and IPA pronunciation.",
      tags: ["audio", "tts", "text-to-speech", "elevenlabs", "voice", "turbo"],
      useCases: [
        "Generate low-latency voiceovers",
        "Narrate content in batches",
        "Direct delivery with audio tags",
        "Control pronunciation with IPA",
        "Prototype voice lines quickly"
      ]
    },

    "google/gemini-3.8-flash-tts": {
      className: "Gemini38FlashTts",
      docstring:
        "Gemini 3.8 Flash TTS generates expressive speech with 30 voices, style instructions, and single-speaker or two-speaker dialogue.",
      tags: ["audio", "tts", "text-to-speech", "gemini", "google", "voice"],
      useCases: [
        "Narrate content with a chosen voice",
        "Direct tone with style instructions",
        "Produce two-speaker dialogue",
        "Generate podcast-style audio",
        "Create voiceovers for video"
      ]
    },

    "google/gemini-3.8-flash-lite-tts": {
      className: "Gemini38FlashLiteTts",
      docstring:
        "Gemini 3.8 Flash Lite TTS generates expressive speech at lower cost with 30 voices, style instructions, and single-speaker or two-speaker dialogue.",
      tags: ["audio", "tts", "text-to-speech", "gemini", "google", "voice"],
      useCases: [
        "Generate low-cost voiceovers in bulk",
        "Direct tone with style instructions",
        "Produce two-speaker dialogue",
        "Narrate drafts and prototypes",
        "Create assistant voice responses"
      ]
    },

    "alibaba/qwen-audio-3-tts": {
      className: "QwenAudio3Tts",
      docstring:
        "Qwen Audio 3.0 TTS (Flash) synthesizes natural speech from text with low latency.",
      tags: ["audio", "tts", "text-to-speech", "qwen", "alibaba"],
      useCases: [
        "Narrate scripts and articles",
        "Voice assistants and chatbots",
        "Generate multilingual voiceovers",
        "Produce audiobook drafts",
        "Add speech to videos"
      ]
    },

    "fal-ai/qwen-3-tts/text-to-speech/1.7b": {
      className: "Qwen3TtsTextToSpeech17B",
      docstring:
        "Qwen-3 TTS 1.7B generates natural-sounding speech from text using the large 1.7-billion parameter model.",
      tags: [
        "audio",
        "tts",
        "qwen",
        "1.7b",
        "text-to-speech",
        "speech-synthesis"
      ],
      useCases: [
        "Generate natural-sounding speech from text",
        "Create voice-overs for videos",
        "Produce audiobook narration",
        "Generate spoken content for applications",
        "Create text-to-speech for accessibility"
      ]
    },
    "fal-ai/qwen-3-tts/text-to-speech/0.6b": {
      className: "Qwen3TtsTextToSpeech06B",
      docstring:
        "Qwen-3 TTS 0.6B generates speech from text efficiently using the compact 600-million parameter model.",
      tags: ["audio", "tts", "qwen", "0.6b", "efficient", "text-to-speech"],
      useCases: [
        "Generate speech efficiently from text",
        "Create fast voice-overs",
        "Produce quick audio narration",
        "Generate spoken content with low latency",
        "Create efficient text-to-speech"
      ]
    },
    "fal-ai/qwen-3-tts/voice-design/1.7b": {
      className: "Qwen3TtsVoiceDesign17B",
      docstring:
        "Qwen-3 TTS Voice Design 1.7B creates custom voice characteristics for personalized speech synthesis.",
      tags: ["audio", "tts", "qwen", "voice-design", "custom", "1.7b"],
      useCases: [
        "Design custom voice characteristics",
        "Create personalized speech synthesis",
        "Generate unique voice styles",
        "Produce custom voice-overs",
        "Create tailored speech synthesis"
      ]
    },
    "fal-ai/vibevoice/0.5b": {
      className: "Vibevoice05B",
      docstring:
        "VibeVoice 0.5B generates expressive and emotive speech from text with natural vocal characteristics.",
      tags: [
        "audio",
        "tts",
        "vibevoice",
        "0.5b",
        "expressive",
        "text-to-speech"
      ],
      useCases: [
        "Generate expressive speech from text",
        "Create emotive voice-overs",
        "Produce natural vocal narration",
        "Generate speech with personality",
        "Create engaging audio content"
      ]
    },
    "fal-ai/maya": {
      className: "Maya",
      docstring:
        "Maya generates high-quality natural speech from text with advanced voice synthesis capabilities.",
      tags: ["audio", "tts", "maya", "high-quality", "text-to-speech"],
      useCases: [
        "Generate high-quality speech from text",
        "Create professional voice-overs",
        "Produce premium audio narration",
        "Generate natural-sounding speech",
        "Create professional audio content"
      ]
    },
    "fal-ai/minimax/speech-2.6-hd": {
      className: "MinimaxSpeech26Hd",
      docstring:
        "Minimax Speech 2.6 HD generates high-definition speech from text with superior audio quality.",
      tags: ["audio", "tts", "minimax", "2.6", "hd", "high-quality"],
      useCases: [
        "Generate HD quality speech from text",
        "Create premium voice-overs",
        "Produce high-fidelity audio narration",
        "Generate superior audio quality speech",
        "Create broadcast-quality audio"
      ],
      enumOverrides: {
        OutputFormat: "MinimaxSpeech26HdOutputFormat"
      }
    },
    "fal-ai/minimax/speech-2.6-turbo": {
      className: "MinimaxSpeech26Turbo",
      docstring:
        "Minimax Speech 2.6 Turbo generates speech from text with optimized speed and good quality.",
      tags: ["audio", "tts", "minimax", "2.6", "turbo", "fast"],
      useCases: [
        "Generate speech quickly from text",
        "Create fast voice-overs",
        "Produce rapid audio narration",
        "Generate speech with turbo speed",
        "Create efficient audio content"
      ],
      enumOverrides: {
        OutputFormat: "MinimaxSpeech26TurboOutputFormat"
      }
    },
    "fal-ai/maya/batch": {
      className: "MayaBatch",
      docstring:
        "Maya Batch TTS generates high-quality speech in batch mode for efficient processing.",
      tags: ["speech", "synthesis", "text-to-speech", "tts", "batch", "maya"],
      useCases: [
        "Generate speech for multiple texts",
        "Batch process narration",
        "Create bulk voice-overs",
        "Efficient audio content creation",
        "Generate multiple speech files"
      ]
    },
    "fal-ai/maya/stream": {
      className: "MayaStream",
      docstring:
        "Maya Stream TTS generates high-quality speech in streaming mode for real-time applications.",
      tags: [
        "speech",
        "synthesis",
        "text-to-speech",
        "tts",
        "streaming",
        "maya"
      ],
      useCases: [
        "Generate speech in real-time",
        "Stream narration dynamically",
        "Create live voice-overs",
        "Real-time audio synthesis",
        "Generate streaming speech"
      ]
    },
    "fal-ai/index-tts-2/text-to-speech": {
      className: "IndexTts2TextToSpeech",
      docstring:
        "Index TTS 2 generates natural-sounding speech from text with advanced neural synthesis.",
      tags: ["speech", "synthesis", "text-to-speech", "tts", "neural"],
      useCases: [
        "Generate natural speech from text",
        "Create voice narration",
        "Produce audio books",
        "Generate voice-overs",
        "Create speech content"
      ]
    },
    "fal-ai/kling-video/v1/tts": {
      className: "KlingVideoV1Tts",
      docstring:
        "Generate speech from text prompts and different voices using the Kling TTS model, which leverages advanced AI techniques to create high-quality text-to-speech.",
      tags: ["speech", "synthesis", "text-to-speech", "tts"],
      useCases: [
        "Voice synthesis for applications",
        "Audiobook narration",
        "Virtual assistant voices",
        "Accessibility solutions",
        "Content localization"
      ]
    },
    "fal-ai/chatterbox/text-to-speech/multilingual": {
      className: "ChatterboxTextToSpeechMultilingual",
      docstring:
        "Whether you're working on memes, videos, games, or AI agents, Chatterbox brings your content to life. Use the first tts from resemble ai.",
      tags: ["speech", "synthesis", "text-to-speech", "tts"],
      useCases: [
        "Voice synthesis for applications",
        "Audiobook narration",
        "Virtual assistant voices",
        "Accessibility solutions",
        "Content localization"
      ]
    },
    "fal-ai/vibevoice/7b": {
      className: "Vibevoice7b",
      docstring:
        "Generate long, expressive multi-voice speech using Microsoft's powerful TTS",
      tags: ["speech", "synthesis", "text-to-speech", "tts"],
      useCases: [
        "Voice synthesis for applications",
        "Audiobook narration",
        "Virtual assistant voices",
        "Accessibility solutions",
        "Content localization"
      ]
    },
    "fal-ai/vibevoice": {
      className: "Vibevoice",
      docstring:
        "Generate long, expressive multi-voice speech using Microsoft's powerful TTS",
      tags: ["speech", "synthesis", "text-to-speech", "tts"],
      useCases: [
        "Voice synthesis for applications",
        "Audiobook narration",
        "Virtual assistant voices",
        "Accessibility solutions",
        "Content localization"
      ]
    },
    "fal-ai/minimax/preview/speech-2.5-hd": {
      className: "MinimaxPreviewSpeech25Hd",
      docstring:
        "Generate speech from text prompts and different voices using the MiniMax Speech-02 HD model, which leverages advanced AI techniques to create high-quality text-to-speech.",
      tags: ["speech", "synthesis", "text-to-speech", "tts"],
      useCases: [
        "Voice synthesis for applications",
        "Audiobook narration",
        "Virtual assistant voices",
        "Accessibility solutions",
        "Content localization"
      ]
    },
    "fal-ai/minimax/preview/speech-2.5-turbo": {
      className: "MinimaxPreviewSpeech25Turbo",
      docstring:
        "Generate fast speech from text prompts and different voices using the MiniMax Speech-02 Turbo model, which leverages advanced AI techniques to create high-quality text-to-speech.",
      tags: ["speech", "synthesis", "text-to-speech", "tts", "fast"],
      useCases: [
        "Voice synthesis for applications",
        "Audiobook narration",
        "Virtual assistant voices",
        "Accessibility solutions",
        "Content localization"
      ]
    },
    "fal-ai/minimax/voice-design": {
      className: "MinimaxVoiceDesign",
      docstring:
        "Design a personalized voice from a text description, and generate speech from text prompts using the MiniMax model, which leverages advanced AI techniques to create high-quality text-to-speech.",
      tags: ["speech", "synthesis", "text-to-speech", "tts"],
      useCases: [
        "Voice synthesis for applications",
        "Audiobook narration",
        "Virtual assistant voices",
        "Accessibility solutions",
        "Content localization"
      ]
    },
    "resemble-ai/chatterboxhd/text-to-speech": {
      className: "ResembleAiChatterboxhdTextToSpeech",
      docstring:
        "Generate expressive, natural speech with Resemble AI's Chatterbox. Features unique emotion control, instant voice cloning from short audio, and built-in watermarking.",
      tags: ["speech", "synthesis", "text-to-speech", "tts"],
      useCases: [
        "Voice synthesis for applications",
        "Audiobook narration",
        "Virtual assistant voices",
        "Accessibility solutions",
        "Content localization"
      ]
    },
    "fal-ai/chatterbox/text-to-speech": {
      className: "ChatterboxTextToSpeech",
      docstring:
        "Whether you're working on memes, videos, games, or AI agents, Chatterbox brings your content to life. Use the first tts from resemble ai.",
      tags: ["speech", "synthesis", "text-to-speech", "tts"],
      useCases: [
        "Voice synthesis for applications",
        "Audiobook narration",
        "Virtual assistant voices",
        "Accessibility solutions",
        "Content localization"
      ]
    },
    "fal-ai/minimax/voice-clone": {
      className: "MinimaxVoiceClone",
      docstring:
        "Clone a voice from a sample audio and generate speech from text prompts using the MiniMax model, which leverages advanced AI techniques to create high-quality text-to-speech.",
      tags: ["speech", "synthesis", "text-to-speech", "tts"],
      useCases: [
        "Voice synthesis for applications",
        "Audiobook narration",
        "Virtual assistant voices",
        "Accessibility solutions",
        "Content localization"
      ]
    },
    "fal-ai/minimax/speech-02-turbo": {
      className: "MinimaxSpeech02Turbo",
      docstring:
        "Generate fast speech from text prompts and different voices using the MiniMax Speech-02 Turbo model, which leverages advanced AI techniques to create high-quality text-to-speech.",
      tags: ["speech", "synthesis", "text-to-speech", "tts", "fast"],
      useCases: [
        "Voice synthesis for applications",
        "Audiobook narration",
        "Virtual assistant voices",
        "Accessibility solutions",
        "Content localization"
      ]
    },
    "fal-ai/minimax/speech-02-hd": {
      className: "MinimaxSpeech02Hd",
      docstring:
        "Generate speech from text prompts and different voices using the MiniMax Speech-02 HD model, which leverages advanced AI techniques to create high-quality text-to-speech.",
      tags: ["speech", "synthesis", "text-to-speech", "tts"],
      useCases: [
        "Voice synthesis for applications",
        "Audiobook narration",
        "Virtual assistant voices",
        "Accessibility solutions",
        "Content localization"
      ]
    },
    "fal-ai/dia-tts": {
      className: "DiaTts",
      docstring:
        "Dia directly generates realistic dialogue from transcripts. Audio conditioning enables emotion control. Produces natural nonverbals like laughter and throat clearing.",
      tags: ["speech", "synthesis", "text-to-speech", "tts"],
      useCases: [
        "Voice synthesis for applications",
        "Audiobook narration",
        "Virtual assistant voices",
        "Accessibility solutions",
        "Content localization"
      ]
    },
    "fal-ai/orpheus-tts": {
      className: "OrpheusTts",
      docstring:
        "Orpheus TTS is a state-of-the-art, Llama-based Speech-LLM designed for high-quality, empathetic text-to-speech generation. This model has been finetuned to deliver human-level speech synthesis, achieving exceptional clarity, expressiveness, and real-time performances.",
      tags: ["speech", "synthesis", "text-to-speech", "tts"],
      useCases: [
        "Voice synthesis for applications",
        "Audiobook narration",
        "Virtual assistant voices",
        "Accessibility solutions",
        "Content localization"
      ]
    },
    "fal-ai/elevenlabs/tts/turbo-v2.5": {
      className: "ElevenlabsTtsTurboV25",
      docstring:
        "Generate high-speed text-to-speech audio using ElevenLabs TTS Turbo v2.5.",
      tags: ["speech", "synthesis", "text-to-speech", "tts", "fast"],
      useCases: [
        "Voice synthesis for applications",
        "Audiobook narration",
        "Virtual assistant voices",
        "Accessibility solutions",
        "Content localization"
      ]
    },
    "fal-ai/gemini-3.1-flash-tts": {
      className: "Gemini31FlashTts",
      docstring: "Gemini 3.1 Flash text-to-speech.",
      tags: ["audio", "tts", "text-to-speech", "gemini"],
      useCases: [
        "Automated content generation",
        "Creative workflows",
        "Batch processing",
        "Professional applications",
        "Rapid prototyping"
      ]
    },
    "async/tts-pro/v1.0": {
      className: "AsyncTtsProV10",
      docstring:
        "Generate professional-quality voiceovers in seconds with Async TTS Pro model text-based control over pauses, emphasis, and timing. Voice ids can be found at https://async.com/developer/voice-library",
      tags: ["generation", "text-to-speech", "tts", "voice", "async", "pro"],
      useCases: [
        "Automated content generation",
        "Creative workflows",
        "Batch processing",
        "Professional applications",
        "Rapid prototyping"
      ]
    },
    "fal-ai/bytedance/seed-speech/tts/v2": {
      className: "BytedanceSeedSpeechTtsV2",
      docstring:
        "Seed Speech developed by ByteDance, is a family of large-scale text-to-speech models capable of synthesizing speech that is virtually indistinguishable from human speech.",
      tags: [
        "generation",
        "text-to-speech",
        "tts",
        "voice",
        "bytedance",
        "seed",
        "speech"
      ],
      useCases: [
        "Automated content generation",
        "Creative workflows",
        "Batch processing",
        "Professional applications",
        "Rapid prototyping"
      ]
    },
    "fal-ai/inworld-tts": {
      className: "InworldTts",
      docstring: "Text to Speech Endpoint for Inworld's TTS-1.5 Max.",
      tags: ["generation", "text-to-speech", "tts", "voice", "inworld"],
      useCases: [
        "Automated content generation",
        "Creative workflows",
        "Batch processing",
        "Professional applications",
        "Rapid prototyping"
      ]
    },
    "fal-ai/minimax/speech-2.8-hd": {
      className: "MinimaxSpeech28Hd",
      docstring:
        "Generate speech from text prompts and different voices using the MiniMax Speech-2.8 HD model, which leverages advanced AI techniques to create high-quality text-to-speech.",
      tags: [
        "generation",
        "text-to-speech",
        "tts",
        "voice",
        "minimax",
        "speech",
        "hd"
      ],
      useCases: [
        "Automated content generation",
        "Creative workflows",
        "Batch processing",
        "Professional applications",
        "Rapid prototyping"
      ]
    },
    "fal-ai/minimax/speech-2.8-turbo": {
      className: "MinimaxSpeech28Turbo",
      docstring:
        "Generate speech from text prompts and different voices using the MiniMax Speech-2.8 Turbo model, which leverages advanced AI techniques to create high-quality text-to-speech.",
      tags: [
        "generation",
        "text-to-speech",
        "tts",
        "voice",
        "minimax",
        "speech",
        "turbo"
      ],
      useCases: [
        "Automated content generation",
        "Creative workflows",
        "Batch processing",
        "Professional applications",
        "Rapid prototyping"
      ]
    },
    "fal-ai/zonos2": {
      className: "Zonos2",
      docstring:
        "Zonos2 is a text-to-speech model that clones a voice from a short sample and speaks naturally across many languages.",
      tags: ["generation", "text-to-speech", "tts", "voice", "zonos2"],
      useCases: [
        "Automated content generation",
        "Creative workflows",
        "Batch processing",
        "Professional applications",
        "Rapid prototyping"
      ]
    },
    "xai/tts/v1": {
      className: "XaiTtsV1",
      docstring:
        "Generate speech with expressive and realistic voices from xAI",
      tags: ["generation", "text-to-speech", "tts", "voice", "xai"],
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
