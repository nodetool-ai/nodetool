---
layout: page
title: "Models & Providers"
description: "Model catalog by task type (text, image, video, audio, 3D, embeddings) with the provider that serves each, local or cloud."
---

This page lists which models exist for each task. Keys and setup for each provider are in [Providers](providers.md). Models that run on your computer are in [Local Models](models.md), and the download panel is in [Models Manager](models-manager.md).

> **Runs:** on your computer or in the cloud, chosen per node. **Needs:** a provider key for cloud models (see [Providers](providers.md)), nothing for local models. **Hardware:** local models need disk space and ideally a GPU or an Apple Silicon Mac. Check each model's download size in the Models Manager.
{: .callout-note}

## Local vs. cloud

| | Local | Cloud (bring your own key) |
|---|---|---|
| Data | Stays on your disk | Sent to the provider |
| Cost | Free after download | Billed by the provider at its own price, with no NodeTool markup |
| Network | Works offline | Needs internet |
| Models | What you downloaded | Latest provider releases |

## If it fails

Missing key, rejected key, rate limit, and insufficient balance errors are described under [Providers: If it fails](providers.md#if-it-fails). Add keys in **Settings → Models & Providers**.

- **Local model not downloaded:** download it in the [Models Manager](models-manager.md) before running. See [Local Models](models.md) for what runs on your machine.

---

## Cloud models

Add a key in **Settings → Models & Providers** and that provider's models appear in the node's model dropdown. Chat model lists usually come straight from the provider, so new releases show up without an update. Most image, video, audio, and 3D model lists ship with NodeTool and grow with each release. Model names below are examples. The secret each provider needs is in [Providers](providers.md).

### Text & chat models (LLMs)

Most people need one row from the first table. The other tables are for running models on your own computer, reaching many companies' models through one key, or using a subscription you already pay for.

**Direct providers.** The company that makes the models also serves them.

| Provider | Model families |
|---|---|
| <img src="assets/icons/openai.svg" width="16" height="16" style="vertical-align: middle;" alt="" /> OpenAI | GPT-5.6 (plus the Sol, Terra, and Luna variants), GPT-5.5, GPT-5.5 Pro, GPT-5.4 with its Pro/mini/nano tiers, GPT-5, GPT-5 mini, GPT-5 nano |
| <img src="assets/icons/anthropic.svg" width="16" height="16" style="vertical-align: middle;" alt="" /> Anthropic | Claude Fable 5, Claude Opus 5, Claude Sonnet 5, Claude Opus 4.8/4.7/4.6, Claude Sonnet 4.6, Claude Haiku 4.5 |
| <img src="assets/icons/gemini.svg" width="16" height="16" style="vertical-align: middle;" alt="" /> Google Gemini | Gemini 3.5 Flash, Gemini 3.1 Pro, Gemini 3.1 Flash-Lite, Gemini 2.5 Pro |
| <img src="assets/icons/xai.svg" width="16" height="16" style="vertical-align: middle;" alt="" /> xAI | Grok 4.7, Grok 4.6, Grok 4.5, Grok 4.3, Grok Build |
| DeepSeek | DeepSeek-V3, DeepSeek-R1 (reasoning) |
| Mistral | Mistral Large, Mistral Medium, Mistral Small, Mixtral, Codestral, Magistral |
| Alibaba Cloud | Qwen3-Max, Qwen-Plus, Qwen-Flash, Qwen-Turbo, Qwen3-VL |
| Moonshot | Kimi K2, Kimi latest |
| <img src="assets/icons/minimax.svg" width="16" height="16" style="vertical-align: middle;" alt="" /> MiniMax | MiniMax M2.7, M2.5, M2.1, M2 (plus high-speed variants) |
| Meta AI | Muse Spark |

**Local engines.** Models run on your computer, with no key and no per-use cost.

| Engine | Models |
|---|---|
| Ollama · vLLM · LM Studio · llama.cpp · llama.cpp local | Any downloadable model the engine runs, such as Llama, Qwen, Gemma, DeepSeek, Mistral, Phi, and GPT-OSS |

**Multi-model routers.** One key reaches models from many companies.

| Provider | Models |
|---|---|
| OpenRouter | 300+ models, including Claude, GPT, Gemini, Llama, Qwen, and DeepSeek |
| Requesty | Claude, GPT, Gemini, DeepSeek, Grok, and more |
| API Route | Claude, GPT, Gemini, and DeepSeek |
| Opper | Claude, GPT, Gemini, DeepSeek, Kimi, and more, hosted in the EU |
| Cheaper Inference | Claude, GPT, Gemini, DeepSeek, and more |
| Runcrate | DeepSeek, Qwen, GLM, Kimi, GPT-OSS, and other downloadable models |
| Standard Compute | Downloadable and commercial models, plus a `StandardCompute` model that picks one for you |
| MartLLM (formerly UberLLM) | Claude, Gemini, DeepSeek, Qwen, and more, plus image models such as FLUX, Seedream, and Qwen Image |
| Morse | GLM, DeepSeek, Qwen, Kimi, and other downloadable models, including uncensored variants |
| Atlara | DeepSeek, GLM, Qwen, and other downloadable models, plus Claude, GPT, and Gemini |
| bf16.ai | Uncensored DeepSeek, GLM, Qwen, and Kimi models, plus `bf16/auto*` smart router aliases |
| Kunavo | Claude and GPT chat models |
| TrustedRouter | Claude, GPT, Gemini, Grok, DeepSeek, Qwen, Kimi, GLM, and more |
| AIGROW | Claude, GPT, Gemini, and other chat models |
| Sidehop | GLM, DeepSeek, Kimi, Qwen, GPT-OSS, and other downloadable models, including uncensored variants |
| Nodecode | Cyber v1, an uncensored DeepSeek V4.1 Flash for coding and authorized security testing |
| Evolink | GPT, Claude, Gemini, and DeepSeek |
| kie.ai | GPT, Claude, Grok, Kimi, DeepSeek, and Gemini |
| FAL | The OpenRouter catalog, on your FAL key |

**Open-model hosts.** These companies serve models that anyone can download, on
their own servers.

| Provider | Models |
|---|---|
| Groq | Llama, Qwen, GPT-OSS, Kimi K2 |
| Cerebras | Llama, Qwen, GPT-OSS |
| Together AI | Llama, Qwen, DeepSeek, Mixtral, GLM, Kimi, and more |
| GMI Cloud | Llama, DeepSeek, Qwen |
| HuggingFace | Popular models on the Hub that a hosting partner is serving right now |

**Your existing subscription.** Sign in instead of pasting a key, and use goes
against the plan you already pay for.

| Provider | Models |
|---|---|
| Codex | GPT chat models, with your ChatGPT sign-in |
| Claude | Claude models, through Claude Code installed on your computer and your Claude plan |

Reasoning, tool calling, and vision input are available where the provider supports them. For local text generation, see [Local Models](models.md#local-inference-engines).

### Models for agents

An agent calls NodeTool's tools on every step, so its model must support tool calling. The language model picker labels each model with what NodeTool knows about it:

| Label | Meaning |
|---|---|
| No tools | The provider says the model can't call tools, so agents can't use it. |
| Free tier | An OpenRouter `:free` route. OpenRouter [limits free models](https://openrouter.ai/docs/api-reference/limits) to 20 requests a minute, and to 50 a day on an account that has bought fewer than 10 credits. An agent run makes a request per step, so a long run often stalls or fails. The paid route of the same model is not under these limits. |
| Agent default | A model NodeTool uses by default for agent work: Claude Sonnet 5.5, Claude Sonnet 5, GPT-6.2, GPT-5.4 mini and Gemini 4 Neon Preview. |
| No label | NodeTool has no information either way. The model may work. |

The labels say whether a model can run an agent. They do not say which model is best for text, image, or video work.

### Image generation models

Generate and edit images with the **Text To Image** and **Image To Image** nodes, or ask the agent.

**Flagship models**

| Model | Provider | Capabilities | Key features |
|-------|----------|-------------|--------------|
| **Black Forest Labs FLUX.2** | <img src="assets/icons/bfl.svg" width="16" height="16" style="vertical-align: middle;" alt="" /> BFL | T2I with control | Photoreal images, multi-reference consistency, accurate text, flexible control |
| **Google Nano Banana 2.0 / Pro** | <img src="assets/icons/gemini.svg" width="16" height="16" style="vertical-align: middle;" alt="" /> Google | High-res T2I/Edit | 2K output, 4K upscaling, better text and character consistency |
| **GPT Image 2** | <img src="assets/icons/openai.svg" width="16" height="16" style="vertical-align: middle;" alt="" /> OpenAI | T2I/Edit | Photorealistic generation and instruction-based editing |
| **Ideogram V3** | Ideogram | T2I/Edit | Typography rendering and artistic style control |
| **Seedream 4.5** | ByteDance | T2I/Edit | High-fidelity generation and instruction-based editing |
| **Z-Image Turbo** | Z-AI | T2I | Fast generation with strong prompt adherence |

**Full catalog by provider**

| Provider | Image models |
|---|---|
| <img src="assets/icons/openai.svg" width="16" height="16" style="vertical-align: middle;" alt="" /> OpenAI | GPT Image 2, GPT Image 1.5, GPT Image 1, GPT Image 1 mini |
| <img src="assets/icons/gemini.svg" width="16" height="16" style="vertical-align: middle;" alt="" /> Google | Gemini 3.1 Flash Image (Nano Banana 2), Gemini 3 Pro Image (Nano Banana Pro) |
| <img src="assets/icons/bfl.svg" width="16" height="16" style="vertical-align: middle;" alt="" /> Black Forest Labs | FLUX.1 [schnell], FLUX.1 [dev], FLUX.1 Pro, FLUX 1.1 Pro, FLUX 1.1 Pro Ultra, FLUX.2 [dev/flex/pro/max], FLUX.2 Klein, FLUX Kontext [pro/max], FLUX Fill, FLUX Canny, FLUX Depth, FLUX Redux, FLUX PuLID |
| Stability AI | Stable Diffusion 1.5, SD 2.1, SDXL, SDXL Lightning, Stable Diffusion 3 Medium, SD 3.5 [medium/large/large turbo], Stable Cascade |
| Qwen | Qwen Image, Qwen Image Edit (2509/2511/Plus), Qwen Image Max, Qwen Image Layered |
| ByteDance | Seedream 3.0, Seedream 4.0, Seedream 4.5, Seedream 5 Lite |
| Ideogram | Ideogram V2, V2 Turbo, V2a, V3 [balanced/quality/turbo], Ideogram Character |
| Recraft | Recraft V3, Recraft 20B, Recraft V4, Recraft V4 Pro (raster + SVG) |
| Others | Kolors, HiDream, Hunyuan Image 3, OmniGen v1/v2, Sana, PixArt-Σ, Aura Flow, CogView4, Luma Photon, GLM Image, Reve, Bria, ERNIE Image, Emu 3.5, Lumina, F-Lite, Fibo, Playground v2.5, Juggernaut, DreamShaper, Proteus, Recraft, Chroma, Janus, MiniMax Image-01, xAI Grok Imagine |
| Upscale & restore | Topaz, Real-ESRGAN, ESRGAN, SUPIR, Clarity Upscaler, SeedVR, GFPGAN, CodeFormer, AuraSR, SwinIR, DDColor |

Access aggregators ([FAL](https://fal.ai/), [Replicate](https://replicate.com/), [kie.ai](https://kie.ai/), and AtlasCloud) carry most of these families, plus community fine-tunes, LoRAs, and control variants.

### Video generation models

Generate video with the **Text To Video** and **Image To Video** nodes, or ask the agent.

**Flagship models**

| Model | Provider | Capabilities | Key features |
|-------|----------|-------------|--------------|
| **OpenAI Sora 2 Pro** | <img src="assets/icons/openai.svg" width="16" height="16" style="vertical-align: middle;" alt="" /> OpenAI | T2V/I2V up to 15s | Realistic motion, refined physics, synchronized native audio, 1080p |
| **Google Veo 3.1** | <img src="assets/icons/gemini.svg" width="16" height="16" style="vertical-align: middle;" alt="" /> Google | T2V/I2V with references | Multi-image references, extended length, native 1080p with synced audio |
| **ByteDance Seedance 2.0** | ByteDance | T2V/I2V | Cinematic video with stable characters and smooth motion |
| **Runway Gen-4 / Aleph** | Runway | T2V/I2V/Extend | Precise motion control and high fidelity |
| **Luma Ray 2** | Luma AI | T2V/I2V/edit | Fast generation and creative editing |
| **xAI Grok Imagine** | <img src="assets/icons/xai.svg" width="16" height="16" style="vertical-align: middle;" alt="" /> xAI | T2V/I2V/T2I | Coherent motion with synchronized audio |
| **Alibaba Wan 2.6** | <img src="assets/icons/alibaba.svg" width="16" height="16" style="vertical-align: middle;" alt="" /> Alibaba | Multi-shot T2V/I2V | Affordable 1080p, stable characters, native audio |
| **MiniMax Hailuo 2.3** | <img src="assets/icons/minimax.svg" width="16" height="16" style="vertical-align: middle;" alt="" /> MiniMax | High-fidelity T2V/I2V | Expressive characters, complex motion and lighting |
| **Kling 3.0** | <img src="assets/icons/kling.svg" width="16" height="16" style="vertical-align: middle;" alt="" /> Kling | T2V/I2V with audio | Synchronized speech, ambient sound, and effects |

**Full catalog by provider**

| Provider | Video models |
|---|---|
| <img src="assets/icons/openai.svg" width="16" height="16" style="vertical-align: middle;" alt="" /> OpenAI | Sora 2, Sora 2 Pro |
| <img src="assets/icons/gemini.svg" width="16" height="16" style="vertical-align: middle;" alt="" /> Google | Veo 3.1, Veo 3.1 Fast, Veo 3.1 Lite, Gemini Omni Flash |
| <img src="assets/icons/kling.svg" width="16" height="16" style="vertical-align: middle;" alt="" /> Kling | Kling 2.1 [standard/pro/master], Kling 2.5 Turbo Pro, Kling 2.6, Kling 3.0, Kling Avatar, Kling Lip Sync |
| ByteDance | Seedance 1.0 [lite/pro], Seedance 1.5 Pro, Seedance 2.0 |
| <img src="assets/icons/alibaba.svg" width="16" height="16" style="vertical-align: middle;" alt="" /> Alibaba | Wan 2.1, Wan 2.2, Wan 2.5, Wan 2.6, Wan VACE |
| <img src="assets/icons/minimax.svg" width="16" height="16" style="vertical-align: middle;" alt="" /> MiniMax | Hailuo 02, Hailuo 2.3, Video-01 [director/live] |
| Runway | Gen-3 Alpha, Gen-4, Gen-4 Turbo, Gen-4.5, Aleph |
| Luma AI | Dream Machine, Ray 2 [540p/720p], Ray Flash 2 |
| PixVerse | PixVerse v4, v4.5, v5, v5.6, v6 |
| Vidu | Vidu 2.0, Vidu Q1 |
| Others | LTX Video, LTX-2, Hunyuan Video (+ v1.5, Avatar, Foley), Mochi v1, CogVideoX-5B, Marey, Lucy, Magi, Kandinsky 5, Sana Video, SkyReels, Stable Video Diffusion, Zeroscope, Pika, xAI Grok Imagine |
| Lip sync & avatars | LatentSync, Lipsync 2 [pro], MultiTalk, OmniHuman, SadTalker, Live Portrait, Stable Avatar, DreamActor, InfiniteTalk |
| Upscale | Topaz Video, SeedVR, Crystal Video Upscaler |

### Speech, audio & music models

Generate speech with the **Text To Speech** node, transcribe with the **Automatic Speech Recognition** node, and create music with the **Text To Music** node or each provider's music nodes.

**Text-to-speech (TTS)**

| Provider | TTS models |
|---|---|
| <img src="assets/icons/openai.svg" width="16" height="16" style="vertical-align: middle;" alt="" /> OpenAI | TTS 1, TTS 1 HD, gpt-4o-mini-tts |
| <img src="assets/icons/elevenlabs.svg" width="16" height="16" style="vertical-align: middle;" alt="" /> ElevenLabs | Eleven v3, Turbo v2.5, Flash v2.5, Multilingual v2 |
| <img src="assets/icons/gemini.svg" width="16" height="16" style="vertical-align: middle;" alt="" /> Google | Gemini TTS, Gemini 3.1 Flash TTS |
| <img src="assets/icons/minimax.svg" width="16" height="16" style="vertical-align: middle;" alt="" /> MiniMax | Speech 02 [hd/turbo], Speech 2.6, Speech 2.8 |
| Open models | Kokoro, Orpheus, Chatterbox [HD/Pro/Turbo/Multilingual], Dia, F5-TTS, XTTS v2, VibeVoice, Zonos, CSM-1B, Index-TTS 2, Qwen 3 TTS, Maya, StyleTTS2, Parler-TTS, Tortoise, VoiceCraft, OpenVoice, Cartesia Sonic |

**Speech recognition (ASR)**

| Provider | ASR models |
|---|---|
| <img src="assets/icons/openai.svg" width="16" height="16" style="vertical-align: middle;" alt="" /> OpenAI | Whisper |
| <img src="assets/icons/gemini.svg" width="16" height="16" style="vertical-align: middle;" alt="" /> Google | Gemini audio transcription |
| <img src="assets/icons/elevenlabs.svg" width="16" height="16" style="vertical-align: middle;" alt="" /> ElevenLabs | Scribe (speech-to-text) |
| Together AI | Whisper Large v3, Voxtral, Parakeet |
| HuggingFace | Whisper and other ASR models, plus MLX Whisper locally |

**Music & sound**

| Provider | Music & sound models |
|---|---|
| Suno (via kie.ai) | Suno: song generation, extend, cover, remix |
| <img src="assets/icons/elevenlabs.svg" width="16" height="16" style="vertical-align: middle;" alt="" /> ElevenLabs | V3 Dialogue, Sound Effects |
| <img src="assets/icons/minimax.svg" width="16" height="16" style="vertical-align: middle;" alt="" /> MiniMax | Music 01, Music 1.5, Music 2.6, Music 3.0 |
| <img src="assets/icons/gemini.svg" width="16" height="16" style="vertical-align: middle;" alt="" /> Google | Lyria 4, Lyria 3.5, Lyria 3 Clip |
| Open models | MusicGen, Stable Audio 2.5, ACE-Step, DiffRhythm, YuE, Riffusion, Flux Music, MMAudio, ThinkSound |

### 3D generation models

Generate 3D models with the **Text To 3D** and **Image To 3D** nodes.

| Model | Provider | Capabilities | Key features |
|-------|----------|-------------|--------------|
| **Meshy AI** | Meshy (`MESHY_API_KEY`) | T2M/I2M | Textured mesh generation |
| **Rodin AI** | Rodin (`RODIN_API_KEY`) | T2M/I2M | High-fidelity 3D creation |

AtlasCloud and Comfy Cloud also list 3D models, including Hunyuan3D on both and TRELLIS.2 on Comfy Cloud. FAL and Replicate run 3D models through their own nodes, not the generic ones. See [Providers](providers.md#media-specialists) for the providers.

### Embedding models

Embedding models turn text into numbers so that [collections](collections.md) can find passages by meaning instead of exact words.

| Provider | Embedding models |
|---|---|
| <img src="assets/icons/openai.svg" width="16" height="16" style="vertical-align: middle;" alt="" /> OpenAI | text-embedding-3-small, text-embedding-3-large, ada-002 |
| <img src="assets/icons/gemini.svg" width="16" height="16" style="vertical-align: middle;" alt="" /> Google | gemini-embedding-2, gemini-embedding-001 |
| Mistral | mistral-embed |
| Cohere | embed-v4.0, embed-english-v3.0, embed-multilingual-v3.0 |
| Voyage AI | voyage-3.5 and the Voyage line |
| Jina AI | jina-embeddings-v3 |
| AssetFeed | assetfeed/assetfeed-embed-v1 |
| Together AI | intfloat/multilingual-e5-large-instruct |
| Ollama · llama.cpp local · Transformers.js | Embedding models that run on your machine with no key (Transformers.js downloads its models on first use) |
| vLLM · OpenRouter · HuggingFace | Any embedding model the server or provider lists |

### Using these models

Suno's operations also have kie.ai nodes (Generate Music, Extend Music, Upload And Cover Audio, Add Vocals, and others). kie.ai and fal.ai carry many of the models above under one key each. Cloud models charge per generation.

---

## Getting Started

**Local:** open **More** on the left rail, choose **Model Manager**, and on an empty install use **Get Started**. It detects your hardware and lists models that fit. Download a chat model and an image model (progress shows under **Downloads** in **More**), then run templates that use them offline.

**Cloud:** get a key from [OpenAI](https://platform.openai.com), [Anthropic](https://www.anthropic.com), or [Google](https://ai.google.dev), paste it in **Settings → Models & Providers**, and select that provider in the AI node.

---
## Detailed Guides

- **[Providers](providers.md)**: which key each provider needs and what it offers
- **[Local Models](models.md)**: engines that run on your machine
- **[HuggingFace Integration](huggingface.md)**: models from the Hugging Face Hub
- **[ComfyUI](comfyui.md)**: run an exported ComfyUI workflow as a node, locally, on a GPU worker, or on Comfy Cloud
- **[Self-Hosted Deployment](self-hosted-deployment.md)**: secure deployments
- **[Deployment Guide](deployment.md)**: cloud infrastructure
