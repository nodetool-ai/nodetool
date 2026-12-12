import type { ModuleConfig } from "../types.js";

export const config: ModuleConfig = {
  configs: {
    "bytedance/seed-audio-1.5/text-to-audio": {
      className: "SeedAudio15TextToAudio",
      docstring:
        "Seed Audio 1.5 generates speech, music, and sound effects from text, with optional audio or image references.",
      tags: [
        "text-to-audio",
        "bytedance",
        "audio",
        "speech",
        "music",
        "sound-effects"
      ]
    },

    "bytedance/seed-tts/v3": {
      className: "SeedTtsV3",
      docstring:
        "Seed TTS 3.0 generates multilingual speech from text with selectable voices and natural-language delivery instructions, plus controls for speaking speed, pitch, and volume.",
      tags: [
        "text-to-audio",
        "bytedance",
        "audio",
        "text-to-speech",
        "multilingual",
        "speechsynthesis"
      ]
    },

    "elevenlabs/sound-effects/v3": {
      className: "ElevenlabsSoundEffectsV3",
      docstring:
        "Generate sound effects up to 30 seconds from a text prompt with ElevenLabs SFX v3, with optional seamless looping.",
      tags: ["text-to-audio", "elevenlabs", "sound", "sfx", "audio"]
    },

    "mureka/api/generate/speech": {
      className: "MurekaApiGenerateSpeech",
      docstring:
        "Synthesizes speech from text using a built-in voice preset or an uploaded custom voice.",
      tags: ["text-to-audio", "mureka", "speech", "texttospeech", "voice"]
    },

    "mureka/v8/generate/instrumental": {
      className: "MurekaV8GenerateInstrumental",
      docstring:
        "Generates instrumental music from a text description or uploaded instrumental reference, with support for multiple variations.",
      tags: [
        "text-to-audio",
        "mureka",
        "music",
        "instrumental",
        "musicgeneration"
      ]
    },

    "mureka/v8/generate/song": {
      className: "MurekaV8GenerateSong",
      docstring:
        "Generates songs from a text prompt or supplied lyrics, with musical style, vocal, reference-audio, and melody controls, plus support for multiple variations.",
      tags: ["text-to-audio", "mureka", "music", "vocals", "songgeneration"]
    },

    "mureka/v8/generate/soundtrack": {
      className: "MurekaV8GenerateSoundtrack",
      docstring:
        "Generates soundtracks from an uploaded image or video, with optional style and mood guidance, audio-range selection, and multiple variations.",
      tags: ["text-to-audio", "mureka"]
    },

    "mureka/v9.5/generate/instrumental": {
      className: "MurekaV95GenerateInstrumental",
      docstring:
        "Generates instrumental music from a text description or uploaded instrumental reference, with support for multiple variations.",
      tags: [
        "text-to-audio",
        "mureka",
        "music",
        "instrumental",
        "musicgeneration"
      ]
    },

    "mureka/v9.5/generate/song": {
      className: "MurekaV95GenerateSong",
      docstring:
        "Generates songs from a text prompt or supplied lyrics, with musical style, vocal, reference-audio, and melody controls, plus support for multiple variations.",
      tags: ["text-to-audio", "mureka", "music", "vocals", "songgeneration"]
    },

    "mureka/v9/generate/instrumental": {
      className: "MurekaV9GenerateInstrumental",
      docstring:
        "Generates instrumental music from a text description or uploaded instrumental reference, with support for multiple variations.",
      tags: [
        "text-to-audio",
        "mureka",
        "music",
        "instrumental",
        "musicgeneration"
      ]
    },

    "mureka/v9/generate/song": {
      className: "MurekaV9GenerateSong",
      docstring:
        "Generates songs from a text prompt or supplied lyrics, with musical style, vocal, reference-audio, and melody controls, plus support for multiple variations.",
      tags: ["text-to-audio", "mureka", "music", "vocals", "songgeneration"]
    },

    "mureka/api/generate/podcast": {
      className: "MurekaPodcast",
      docstring:
        "Mureka turns an ordered list of conversation turns, each with text and a voice, into podcast audio.",
      tags: [
        "audio",
        "generation",
        "text-to-audio",
        "mureka",
        "podcast",
        "speech"
      ]
    },

    "mirelo-ai/sfx2.0/text-to-audio": {
      className: "Sfx20TextToAudio",
      docstring: "Mirelo SFX 2.0 generates sound effects from a text prompt.",
      tags: ["audio", "text-to-audio", "sound-effects", "mirelo-ai"]
    },

    "mureka/api/generate/song": {
      className: "MurekaSong",
      docstring:
        "Mureka generates a song with vocals from lyrics and a style prompt.",
      tags: ["audio", "text-to-audio", "music", "song", "mureka"]
    },

    "mureka/api/generate/instrumental": {
      className: "MurekaInstrumental",
      docstring: "Mureka generates an instrumental track from a style prompt.",
      tags: ["audio", "text-to-audio", "music", "instrumental", "mureka"]
    },

    "fal-ai/ace-step/prompt-to-audio": {
      className: "ACEStepPromptToAudio",
      docstring:
        "ACE-Step generates music from text prompts with high-quality audio synthesis.",
      tags: ["audio", "generation", "music", "ace-step", "text-to-audio"],
      useCases: [
        "Generate music from text descriptions",
        "Create background music for videos",
        "Produce royalty-free music",
        "Generate audio soundtracks",
        "Create custom music compositions"
      ]
    },
    "fal-ai/ace-step": {
      className: "ACEStep",
      docstring:
        "ACE-Step generates music with lyrics from text using advanced audio synthesis.",
      tags: [
        "audio",
        "generation",
        "music",
        "lyrics",
        "ace-step",
        "text-to-audio"
      ],
      useCases: [
        "Generate songs with lyrics",
        "Create music with vocal tracks",
        "Produce complete songs from text",
        "Generate lyrical content",
        "Create vocal music compositions"
      ]
    },
    "fal-ai/csm-1b": {
      className: "CSM1B",
      docstring:
        "CSM (Conversational Speech Model) generates natural conversational speech from text.",
      tags: ["audio", "speech", "tts", "conversational", "text-to-speech"],
      useCases: [
        "Generate natural conversation audio",
        "Create dialogue for characters",
        "Produce conversational voice content",
        "Generate realistic speech",
        "Create interactive voice responses"
      ]
    },
    "fal-ai/diffrhythm": {
      className: "DiffRhythm",
      docstring:
        "DiffRhythm generates rhythmic music and beats using diffusion models.",
      tags: [
        "audio",
        "generation",
        "rhythm",
        "beats",
        "music",
        "text-to-audio"
      ],
      useCases: [
        "Generate rhythmic music",
        "Create drum beats",
        "Produce percussion tracks",
        "Generate rhythm patterns",
        "Create beat sequences"
      ]
    },
    "fal-ai/elevenlabs/tts/multilingual-v2": {
      className: "ElevenLabsTTSMultilingualV2",
      docstring:
        "ElevenLabs Multilingual TTS v2 generates natural speech in multiple languages.",
      tags: [
        "audio",
        "tts",
        "speech",
        "multilingual",
        "elevenlabs",
        "text-to-speech"
      ],
      useCases: [
        "Generate multilingual speech",
        "Create voiceovers in multiple languages",
        "Produce localized audio content",
        "Generate international voice content",
        "Create translated audio"
      ]
    },
    "fal-ai/elevenlabs/text-to-dialogue/eleven-v3": {
      className: "ElevenLabsTextToDialogueV3",
      docstring:
        "ElevenLabs Text to Dialogue v3 generates conversational dialogue with multiple speakers.",
      tags: [
        "audio",
        "dialogue",
        "conversation",
        "elevenlabs",
        "text-to-speech"
      ],
      useCases: [
        "Generate multi-speaker dialogue",
        "Create conversational audio",
        "Produce podcast-style content",
        "Generate character conversations",
        "Create interactive dialogues"
      ]
    },
    "fal-ai/elevenlabs/sound-effects/v2": {
      className: "ElevenLabsSoundEffectsV2",
      docstring:
        "ElevenLabs Sound Effects v2 generates custom sound effects from text descriptions.",
      tags: ["audio", "sound-effects", "sfx", "elevenlabs", "text-to-audio"],
      useCases: [
        "Generate custom sound effects",
        "Create audio effects for videos",
        "Produce game sound effects",
        "Generate environmental sounds",
        "Create audio atmosphere"
      ]
    },
    "fal-ai/elevenlabs/tts/eleven-v3": {
      className: "ElevenLabsTTSV3",
      docstring:
        "ElevenLabs TTS v3 generates high-quality natural speech with advanced voice control.",
      tags: ["audio", "tts", "speech", "elevenlabs", "text-to-speech"],
      useCases: [
        "Generate high-quality voiceovers",
        "Create natural speech audio",
        "Produce professional narration",
        "Generate expressive speech",
        "Create audiobook content"
      ]
    },
    "fal-ai/elevenlabs/music": {
      className: "ElevenLabsMusic",
      docstring:
        "ElevenLabs Music generates custom music compositions from text descriptions.",
      tags: ["audio", "music", "generation", "elevenlabs", "text-to-audio"],
      useCases: [
        "Generate custom music",
        "Create background scores",
        "Produce original compositions",
        "Generate mood music",
        "Create cinematic soundtracks"
      ]
    },
    "fal-ai/f5-tts": {
      className: "F5TTS",
      docstring:
        "F5 TTS generates natural speech with fast inference and high quality.",
      tags: ["audio", "tts", "speech", "fast", "text-to-speech"],
      useCases: [
        "Fast speech generation",
        "Real-time TTS applications",
        "Quick voiceover creation",
        "Efficient speech synthesis",
        "Rapid audio production"
      ]
    },
    "fal-ai/kokoro": {
      className: "Kokoro",
      docstring:
        "Kokoro generates expressive and emotional speech with advanced prosody control.",
      tags: [
        "audio",
        "tts",
        "speech",
        "expressive",
        "emotional",
        "text-to-speech"
      ],
      useCases: [
        "Generate expressive speech",
        "Create emotional voiceovers",
        "Produce dramatic narration",
        "Generate character voices",
        "Create emotive audio content"
      ]
    },
    "fal-ai/stable-audio": {
      className: "StableAudio",
      docstring:
        "Stable Audio generates high-quality audio from text with consistent results.",
      tags: ["audio", "generation", "stable", "music", "text-to-audio"],
      useCases: [
        "Generate consistent audio",
        "Create reliable soundtracks",
        "Produce predictable audio",
        "Generate stable music",
        "Create dependable audio content"
      ]
    },
    "fal-ai/minimax-music/v2": {
      className: "MinimaxMusicV2",
      docstring: "Minimax Music",
      tags: ["audio", "generation", "text-to-audio", "tts", "professional"],
      useCases: [
        "Automated content generation",
        "Creative workflows",
        "Batch processing",
        "Professional applications",
        "Rapid prototyping"
      ]
    },
    "beatoven/sound-effect-generation": {
      className: "BeatovenSoundEffectGeneration",
      docstring: "Sound Effect Generation",
      tags: ["audio", "generation", "text-to-audio", "tts"],
      useCases: [
        "Automated content generation",
        "Creative workflows",
        "Batch processing",
        "Professional applications",
        "Rapid prototyping"
      ]
    },
    "beatoven/music-generation": {
      className: "BeatovenMusicGeneration",
      docstring: "Music Generation",
      tags: ["audio", "generation", "text-to-audio", "tts"],
      useCases: [
        "Automated content generation",
        "Creative workflows",
        "Batch processing",
        "Professional applications",
        "Rapid prototyping"
      ]
    },
    "fal-ai/minimax-music/v1.5": {
      className: "MinimaxMusicV15",
      docstring: "MiniMax (Hailuo AI) Music v1.5",
      tags: ["audio", "generation", "text-to-audio", "tts", "professional"],
      useCases: [
        "Automated content generation",
        "Creative workflows",
        "Batch processing",
        "Professional applications",
        "Rapid prototyping"
      ]
    },
    "fal-ai/stable-audio-25/text-to-audio": {
      className: "StableAudio25TextToAudio",
      docstring: "Stable Audio 2.5",
      tags: ["audio", "generation", "text-to-audio", "tts"],
      useCases: [
        "Automated content generation",
        "Creative workflows",
        "Batch processing",
        "Professional applications",
        "Rapid prototyping"
      ]
    },
    "fal-ai/lyria2": {
      className: "Lyria2",
      docstring:
        "Lyria 2 is Google's latest music generation model, you can generate any type of music with this model.",
      tags: ["audio", "generation", "text-to-audio", "sound"],
      useCases: [
        "Sound effect generation",
        "Music composition",
        "Audio content creation",
        "Background music generation",
        "Podcast audio production"
      ]
    },
    "cassetteai/sound-effects-generator": {
      className: "CassetteaiSoundEffectsGenerator",
      docstring:
        "Create stunningly realistic sound effects in seconds - CassetteAI's Sound Effects Model generates high-quality SFX up to 30 seconds long in just 1 second of processing time",
      tags: ["audio", "generation", "text-to-audio", "sound"],
      useCases: [
        "Sound effect generation",
        "Music composition",
        "Audio content creation",
        "Background music generation",
        "Podcast audio production"
      ]
    },
    "cassetteai/music-generator": {
      className: "CassetteaiMusicGenerator",
      docstring:
        "CassetteAI's model generates a 30-second sample in under 2 seconds and a full 3-minute track in under 10 seconds. At 44.1 kHz stereo audio, expect a level of professional consistency with no breaks, no squeaks, and no random interruptions in your creations.",
      tags: ["audio", "generation", "text-to-audio", "sound"],
      useCases: [
        "Sound effect generation",
        "Music composition",
        "Audio content creation",
        "Background music generation",
        "Podcast audio production"
      ]
    },
    "fal-ai/kokoro/hindi": {
      className: "KokoroHindi",
      docstring:
        "A fast and expressive Hindi text-to-speech model with clear pronunciation and accurate intonation.",
      tags: ["audio", "generation", "text-to-audio", "sound"],
      useCases: [
        "Sound effect generation",
        "Music composition",
        "Audio content creation",
        "Background music generation",
        "Podcast audio production"
      ]
    },
    "fal-ai/kokoro/british-english": {
      className: "KokoroBritishEnglish",
      docstring:
        "A high-quality British English text-to-speech model offering natural and expressive voice synthesis.",
      tags: ["audio", "generation", "text-to-audio", "sound"],
      useCases: [
        "Sound effect generation",
        "Music composition",
        "Audio content creation",
        "Background music generation",
        "Podcast audio production"
      ]
    },
    "fal-ai/kokoro/american-english": {
      className: "KokoroAmericanEnglish",
      docstring:
        "Kokoro is a lightweight text-to-speech model that delivers comparable quality to larger models while being significantly faster and more cost-efficient.",
      tags: ["audio", "generation", "text-to-audio", "sound"],
      useCases: [
        "Sound effect generation",
        "Music composition",
        "Audio content creation",
        "Background music generation",
        "Podcast audio production"
      ]
    },
    "fal-ai/zonos": {
      className: "Zonos",
      docstring:
        "Clone voice of any person and speak anything in their voice using zonos' voice cloning.",
      tags: ["audio", "generation", "text-to-audio", "sound"],
      useCases: [
        "Sound effect generation",
        "Music composition",
        "Audio content creation",
        "Background music generation",
        "Podcast audio production"
      ]
    },
    "fal-ai/kokoro/italian": {
      className: "KokoroItalian",
      docstring:
        "A high-quality Italian text-to-speech model delivering smooth and expressive speech synthesis.",
      tags: ["audio", "generation", "text-to-audio", "sound"],
      useCases: [
        "Sound effect generation",
        "Music composition",
        "Audio content creation",
        "Background music generation",
        "Podcast audio production"
      ]
    },
    "fal-ai/kokoro/brazilian-portuguese": {
      className: "KokoroBrazilianPortuguese",
      docstring:
        "A natural and expressive Brazilian Portuguese text-to-speech model optimized for clarity and fluency.",
      tags: ["audio", "generation", "text-to-audio", "sound"],
      useCases: [
        "Sound effect generation",
        "Music composition",
        "Audio content creation",
        "Background music generation",
        "Podcast audio production"
      ]
    },
    "fal-ai/kokoro/french": {
      className: "KokoroFrench",
      docstring:
        "An expressive and natural French text-to-speech model for both European and Canadian French.",
      tags: ["audio", "generation", "text-to-audio", "sound"],
      useCases: [
        "Sound effect generation",
        "Music composition",
        "Audio content creation",
        "Background music generation",
        "Podcast audio production"
      ]
    },
    "fal-ai/kokoro/japanese": {
      className: "KokoroJapanese",
      docstring:
        "A fast and natural-sounding Japanese text-to-speech model optimized for smooth pronunciation.",
      tags: ["audio", "generation", "text-to-audio", "sound"],
      useCases: [
        "Sound effect generation",
        "Music composition",
        "Audio content creation",
        "Background music generation",
        "Podcast audio production"
      ]
    },
    "fal-ai/kokoro/mandarin-chinese": {
      className: "KokoroMandarinChinese",
      docstring:
        "A highly efficient Mandarin Chinese text-to-speech model that captures natural tones and prosody.",
      tags: ["audio", "generation", "text-to-audio", "sound"],
      useCases: [
        "Sound effect generation",
        "Music composition",
        "Audio content creation",
        "Background music generation",
        "Podcast audio production"
      ]
    },
    "fal-ai/kokoro/spanish": {
      className: "KokoroSpanish",
      docstring:
        "A natural-sounding Spanish text-to-speech model optimized for Latin American and European Spanish.",
      tags: ["audio", "generation", "text-to-audio", "sound"],
      useCases: [
        "Sound effect generation",
        "Music composition",
        "Audio content creation",
        "Background music generation",
        "Podcast audio production"
      ]
    },
    "fal-ai/yue": {
      className: "Yue",
      docstring:
        "YuE is a groundbreaking series of open-source foundation models designed for music generation, specifically for transforming lyrics into full songs.",
      tags: ["audio", "generation", "text-to-audio", "sound"],
      useCases: [
        "Sound effect generation",
        "Music composition",
        "Audio content creation",
        "Background music generation",
        "Podcast audio production"
      ]
    },
    "fal-ai/mmaudio-v2/text-to-audio": {
      className: "MmaudioV2TextToAudio",
      docstring:
        "MMAudio generates synchronized audio given text inputs. It can generate sounds described by a prompt.",
      tags: ["audio", "generation", "text-to-audio", "sound"],
      useCases: [
        "Sound effect generation",
        "Music composition",
        "Audio content creation",
        "Background music generation",
        "Podcast audio production"
      ]
    },
    "fal-ai/minimax-music": {
      className: "MinimaxMusic",
      docstring:
        "Generate music from text prompts using the MiniMax model, which leverages advanced AI techniques to create high-quality, diverse musical compositions.",
      tags: ["audio", "generation", "text-to-audio", "sound"],
      useCases: [
        "Sound effect generation",
        "Music composition",
        "Audio content creation",
        "Background music generation",
        "Podcast audio production"
      ]
    },
    "fal-ai/minimax-music/v2.5": {
      className: "MinimaxMusicV25",
      docstring: "MiniMax Music v2.5: text-to-music generation.",
      tags: ["audio", "music", "text-to-audio", "minimax"],
      useCases: [
        "Automated content generation",
        "Creative workflows",
        "Batch processing",
        "Professional applications",
        "Rapid prototyping"
      ]
    },
    "fal-ai/minimax-music/v2.6": {
      className: "MinimaxMusicV26",
      docstring: "MiniMax Music v2.6: text-to-music generation.",
      tags: ["audio", "music", "text-to-audio", "minimax"],
      useCases: [
        "Automated content generation",
        "Creative workflows",
        "Batch processing",
        "Professional applications",
        "Rapid prototyping"
      ]
    },
    "bytedance/seed-audio-1.0": {
      className: "SeedAudio10",
      docstring:
        "Seed Audio 1.0 is a new audio model from Bytedance that can generate high-quality, natural sounding audio using text, reference audios or an image.",
      tags: ["generation", "text-to-audio", "audio", "bytedance", "seed"],
      useCases: [
        "Automated content generation",
        "Creative workflows",
        "Batch processing",
        "Professional applications",
        "Rapid prototyping"
      ]
    },
    "fal-ai/gemini-tts": {
      className: "GeminiTts",
      docstring: "Use Gemini TTS Models to convert your prompts to real audio.",
      tags: ["generation", "text-to-audio", "audio", "gemini", "tts"],
      useCases: [
        "Automated content generation",
        "Creative workflows",
        "Batch processing",
        "Professional applications",
        "Rapid prototyping"
      ]
    },
    "fal-ai/ltx-2.3-quality/text-to-audio": {
      className: "Ltx23QualityTextToAudio",
      docstring: "Text to Audio high-quality using LTX-2.3",
      tags: ["generation", "text-to-audio", "audio", "ltx", "quality"],
      useCases: [
        "Automated content generation",
        "Creative workflows",
        "Batch processing",
        "Professional applications",
        "Rapid prototyping"
      ]
    },
    "fal-ai/ltx-2.3-quality/text-to-audio/lora": {
      className: "Ltx23QualityTextToAudioLora",
      docstring: "Text to Audio high-quality using LTX-2.3 with Lora",
      tags: ["generation", "text-to-audio", "audio", "ltx", "quality", "lora"],
      useCases: [
        "Automated content generation",
        "Creative workflows",
        "Batch processing",
        "Professional applications",
        "Rapid prototyping"
      ]
    },
    "fal-ai/lyria3": {
      className: "Lyria3",
      docstring: "Lyria 3 is most recent music model from Google",
      tags: ["generation", "text-to-audio", "audio", "lyria3"],
      useCases: [
        "Automated content generation",
        "Creative workflows",
        "Batch processing",
        "Professional applications",
        "Rapid prototyping"
      ]
    },
    "fal-ai/lyria3/pro": {
      className: "Lyria3Pro",
      docstring: "Lyria 3 Pro is the latest music model from Google",
      tags: ["generation", "text-to-audio", "audio", "lyria3", "pro"],
      useCases: [
        "Automated content generation",
        "Creative workflows",
        "Batch processing",
        "Professional applications",
        "Rapid prototyping"
      ]
    },
    "fal-ai/stable-audio-3/medium/base/text-to-audio": {
      className: "StableAudio3MediumBaseTextToAudio",
      docstring:
        "Stable Audio 3 Medium Base is the foundational 1.4 billion parameter text-to-audio checkpoint generating stereo music up to 6 minutes, intended as the unmodified base for custom fine-tuning workflows.",
      tags: [
        "generation",
        "text-to-audio",
        "audio",
        "stable",
        "medium",
        "base"
      ],
      useCases: [
        "Automated content generation",
        "Creative workflows",
        "Batch processing",
        "Professional applications",
        "Rapid prototyping"
      ]
    },
    "fal-ai/stable-audio-3/medium/text-to-audio": {
      className: "StableAudio3MediumTextToAudio",
      docstring:
        "Stable Audio 3 Medium is a 1.4 billion parameter latent diffusion model that generates high-quality stereo music up to 6 minutes from text prompts, trained on fully licensed data for safe commercial use.",
      tags: ["generation", "text-to-audio", "audio", "stable", "medium"],
      useCases: [
        "Automated content generation",
        "Creative workflows",
        "Batch processing",
        "Professional applications",
        "Rapid prototyping"
      ]
    },
    "fal-ai/stable-audio-3/small/music/base/text-to-audio": {
      className: "StableAudio3SmallMusicBaseTextToAudio",
      docstring:
        "Stable Audio 3 Small Music Base is the foundational 459 million parameter checkpoint generating full music compositions up to 2 minutes from text prompts, intended as the unmodified base for fine-tuning.",
      tags: [
        "generation",
        "text-to-audio",
        "audio",
        "stable",
        "small",
        "music",
        "base"
      ],
      useCases: [
        "Automated content generation",
        "Creative workflows",
        "Batch processing",
        "Professional applications",
        "Rapid prototyping"
      ]
    },
    "fal-ai/stable-audio-3/small/music/text-to-audio": {
      className: "StableAudio3SmallMusicTextToAudio",
      docstring:
        "Stable Audio 3 Small Music is a 459 million parameter latent diffusion model that generates full stereo music compositions up to 2 minutes from text prompts, lightweight enough for on-device deployment.",
      tags: [
        "generation",
        "text-to-audio",
        "audio",
        "stable",
        "small",
        "music"
      ],
      useCases: [
        "Automated content generation",
        "Creative workflows",
        "Batch processing",
        "Professional applications",
        "Rapid prototyping"
      ]
    },
    "fal-ai/stable-audio-3/small/sfx/base/text-to-audio": {
      className: "StableAudio3SmallSfxBaseTextToAudio",
      docstring:
        "Stable Audio 3 Small SFX Base is the foundational 459 million parameter checkpoint generating sound effects from text prompts, intended as the unmodified base for fine-tuning.",
      tags: [
        "generation",
        "text-to-audio",
        "audio",
        "stable",
        "small",
        "sfx",
        "base"
      ],
      useCases: [
        "Automated content generation",
        "Creative workflows",
        "Batch processing",
        "Professional applications",
        "Rapid prototyping"
      ]
    },
    "fal-ai/stable-audio-3/small/sfx/text-to-audio": {
      className: "StableAudio3SmallSfxTextToAudio",
      docstring:
        "Stable Audio 3 Small SFX is a 459 million parameter latent diffusion model that generates high-quality sound effects from text prompts, designed for on-device deployment on mobile phones and consumer laptops.",
      tags: ["generation", "text-to-audio", "audio", "stable", "small", "sfx"],
      useCases: [
        "Automated content generation",
        "Creative workflows",
        "Batch processing",
        "Professional applications",
        "Rapid prototyping"
      ]
    },
    "mirelo-ai/sfx1.6/text-to-audio": {
      className: "Sfx16TextToAudio",
      docstring:
        "Generate ambient sounds for any text prompt. Now you can turn any SFX into a natural loop for ambient soundscapes.",
      tags: [
        "generation",
        "text-to-audio",
        "audio",
        "mirelo",
        "sfx1",
        "mirelo-ai"
      ],
      useCases: [
        "Automated content generation",
        "Creative workflows",
        "Batch processing",
        "Professional applications",
        "Rapid prototyping"
      ]
    },
    "sonilo/v1.1/text-to-music": {
      className: "SoniloV11TextToMusic",
      docstring:
        "Generates licensed, commercial-use-safe music from a single text prompt, with full control over style, mood, instrumentation, and exact duration.",
      tags: ["generation", "text-to-audio", "audio", "sonilo", "music"],
      useCases: [
        "Automated content generation",
        "Creative workflows",
        "Batch processing",
        "Professional applications",
        "Rapid prototyping"
      ]
    },
    "sonilo/v1.1/text-to-sound-effects": {
      className: "SoniloV11TextToSoundEffects",
      docstring:
        "Generates high-quality, commercial-use-safe sound effects from a text prompt, with full control over type, texture, intensity, and exact duration.",
      tags: [
        "generation",
        "text-to-audio",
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
    },

    "minimax/music-3": {
      className: "MinimaxMusic3",
      docstring:
        "MiniMax Music 3 generates complete songs up to five minutes long from a prompt and lyrics.",
      tags: [
        "generation",
        "audio",
        "music",
        "text-to-audio",
        "song",
        "minimax"
      ],
      useCases: [
        "Generate a full-length song from a brief",
        "Write backing music for a video",
        "Produce royalty-free tracks",
        "Turn lyrics into a finished song",
        "Create theme music for a product"
      ]
    },

    "google/lyria-3.5": {
      className: "Lyria35",
      docstring:
        "Google DeepMind Lyria 3.5 generates music from a text prompt, with an optional image for mood and an optional negative prompt.",
      tags: [
        "audio",
        "music",
        "generation",
        "text-to-audio",
        "lyria",
        "google"
      ],
      useCases: [
        "Score a video from a text brief",
        "Generate music that matches an image",
        "Draft songs with lyrics",
        "Produce background tracks",
        "Explore genres and arrangements"
      ]
    },

    "elevenlabs/music/v2.5": {
      className: "ElevenLabsMusicV25",
      docstring:
        "ElevenLabs Music v2.5 generates music from a prompt or a section-by-section composition plan, with length and instrumental controls.",
      tags: ["audio", "music", "generation", "text-to-audio", "elevenlabs"],
      useCases: [
        "Score a video to a set length",
        "Compose a track section by section",
        "Generate instrumental background music",
        "Produce songs with vocals",
        "Create jingles and stingers"
      ]
    },

    "elevenlabs/music/v2": {
      className: "ElevenLabsMusicV2",
      docstring:
        "ElevenLabs Music v2 generates music from a prompt or a section-by-section composition plan, with length and instrumental controls.",
      tags: ["audio", "music", "generation", "text-to-audio", "elevenlabs"],
      useCases: [
        "Score a video to a set length",
        "Compose a track section by section",
        "Generate instrumental background music",
        "Produce songs with vocals",
        "Create jingles and stingers"
      ]
    }
  }
};
