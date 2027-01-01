---
layout: page
title: "OpenAI-Compatible Providers: Add a Provider or Models"
description: "How to add a new OpenAI-compatible cloud provider (Groq, Mistral, DeepSeek, etc.) or adjust an existing one's model list."
---

These providers share one implementation pattern:
**Groq**, **Mistral**, **DeepSeek**, **Moonshot (Kimi)**, **Cerebras**, **Alibaba Cloud (Qwen)**, **Cohere**, **OpenRouter**, **Requesty**, **Opper**, **API Route**, **Cheaper Inference**, **Runcrate**, **Standard Compute**, **MartLLM**, **Morse**, **Atlara**, **bf16.ai**, **Kunavo**, **TrustedRouter**, **AIGROW**, **Sidehop**, and **QuickSilver Pro**.

> **Runs:** cloud. **Needs:** one key per provider, for example `GROQ_API_KEY`, `MISTRAL_API_KEY`, `DEEPSEEK_API_KEY`, `KIMI_API_KEY` (Moonshot), `CEREBRAS_API_KEY`, `DASHSCOPE_API_KEY` (Alibaba Cloud), `COHERE_API_KEY`, `OPENROUTER_API_KEY`, `REQUESTY_API_KEY`, `OPPER_API_KEY`, `API_ROUTE_API_KEY`, `CHEAPER_INFERENCE_API_KEY`, `RUNCRATE_API_KEY`, `STANDARDCOMPUTE_API_KEY`, `UBERLLM_API_KEY`, `MORSE_API_KEY`, `ATLARA_API_KEY`, `BF16_API_KEY`, `KUNAVO_API_KEY`, `TRUSTEDROUTER_API_KEY`, `AIGROW_API_KEY`, `SIDEHOP_API_KEY`, `QUICKSILVERPRO_API_KEY`. Each provider's `requiredSecrets()` names its key.
{: .callout-note}

## No code needed: add an endpoint from Settings

Most OpenAI-compatible endpoints (a proxy, a company gateway, a self-hosted
router) need nothing from this guide. **Settings → Models & Providers →
OpenAI-compatible endpoints → Add endpoint** takes a name, a slug, a base URL
and an optional API key, and the provider appears in the model menu straight
away. Add as many as you like.

The slug becomes the wire id: `myproxy` → `custom_myproxy`, which is what lands
on model objects, spans and saved workflows. It is fixed once created, because
renaming it would orphan every model reference in a saved graph.

The endpoint and key are stored per account and encrypted, and they also read
from the environment under the same names, so a server can be configured with
no database writes:

```bash
CUSTOM_MYPROXY_BASE_URL=https://proxy.example.com/v1
CUSTOM_MYPROXY_API_KEY=sk-…
```

Include the version path the endpoint serves (usually `/v1`) in the URL, the
same way you would set `baseURL` on an OpenAI client. Models come from
`GET <base_url>/models`. Endpoints without that route take a hand-written list
of model ids instead.

An aggregator often lists chat, image and video models side by side. Each
listed model goes to the matching node pickers:

- An exact `capability` of `text_to_image`, `image_to_image`,
  `text_to_video` or `image_to_video` decides the picker and advertises only
  that task. Image and video rows with a missing or different `capability`,
  including hand-written model lists, continue to advertise both directions.
- Other vendor fields decide the media kind next. A `type`, `model_type`,
  `task`, `category` or `mode` naming image or video counts, as does
  OpenRouter-style `output_modalities`. A model whose output is image and text
  stays a chat model.
- Otherwise the id decides. Family names such as `flux`, `dall-e`, `seedream`
  and `imagen` mean image, and `kling`, `veo`, `sora` and `seedance` mean
  video. A model classified only by its id also stays in the chat picker, so a
  misread chat model can still be picked.
- The **Image models** and **Video models** fields in the endpoint dialog
  override both, for ids the detection misses. They are stored in the catalog
  as `image_models` and `video_models`.

Image models call `POST <base_url>/images/generations` and `/images/edits`
with the requested size passed through unchanged. Video models call the
OpenAI video API: `POST <base_url>/videos`, then poll until the clip is done.
**Test** reports how many chat, image and video models the endpoint serves,
and runs on its own after each save.

A listing row may also declare the request shapes the model accepts. Every
field is optional:

| Field | Value | Applies to |
|-------|-------|------------|
| `sizes` | `"<width>x<height>"` strings, such as `"768x768"` | image, video |
| `aspect_ratios` | `"<w>:<h>"` strings, such as `"16:9"` | image, video |
| `resolutions` | preset names, such as `"1K"` or `"720p"` | image, video |
| `durations` | clip lengths in seconds, such as `[5, 10]` | video |
| `max_input_images` | the most source images an edit takes | image |

```json
{ "id": "example-t2i", "type": "image", "capability": "text_to_image", "sizes": ["768x768"] }
```

A declared field narrows the picker: aspect ratios come from `aspect_ratios`,
or from the ratios of `sizes`, and video resolutions from `resolutions`, or
from the short side of each size (`1280x720` is `720p`). NodeTool refuses a
request outside the declared values before it calls the endpoint, and the
error lists what the model accepts. It never sends a different size or
duration in its place. For video, the requested aspect ratio and resolution
must name one declared size, and that exact size and duration are sent
instead of the snapping the OpenAI video API needs. A value the request
leaves unset takes the first declared one.

A missing or malformed field declares nothing, and the request goes out
unchanged with the node's own options, as it does for endpoints that send no
profile. A hand-written model list carries no profile. An id marked in the
**Image models** or **Video models** field keeps the profile its listing row
declares.

| What | Path |
|------|------|
| Ids, secret names, validation | `packages/protocol/src/custom-providers.ts` |
| Chat, image and video classification | `packages/runtime/src/providers/custom-model-kinds.ts` |
| Media profiles: parsing and request checks | `packages/runtime/src/providers/custom-media-profile.ts` |
| The provider | `packages/runtime/src/providers/custom-openai-provider.ts` |
| Registration | `packages/runtime/src/providers/custom-provider-registry.ts` |
| Storage + registry sync | `packages/websocket/src/custom-providers.ts` |
| API | `packages/websocket/src/trpc/routers/custom-providers.ts` (`customProviders.list\|save\|delete\|test`) |
| UI | `web/src/components/menus/CustomProvidersSection.tsx` |

Write a provider file instead when the endpoint needs more than the OpenAI
routes over a base URL: its own media API, non-standard request fields,
per-model tool support, size limits the listing cannot declare, or a curated model list that ships
with NodeTool. That is the rest of this guide.

## TL;DR

- Each provider fetches its `/models` endpoint at runtime, so new upstream models need no code change.
- A new provider is three edits: one constant in `@nodetool-ai/protocol`, one file of about 45 lines in `packages/runtime/src/providers/`, one `registerBuiltinProvider` call in the runtime index.
- Cohere subclasses `BaseProvider` directly (embeddings only, no chat). Every other provider here subclasses `OpenAICompatProvider`, which owns the chat path.

## Where things live

| What | Path |
|------|------|
| Provider ID constants | `packages/protocol/src/api-types.ts` (`PROVIDER_IDS` const) |
| Provider source files | `packages/runtime/src/providers/<name>-provider.ts` |
| Registration + exports | `packages/runtime/src/providers/index.ts` |
| Compat base class (chat, model listing helpers) | `packages/runtime/src/providers/openai-compat-provider.ts` |
| OpenAI base class (images, ASR, TTS, embeddings) | `packages/runtime/src/providers/openai-provider.ts` |
| Base class for all providers | `packages/runtime/src/providers/base-provider.ts` |
| Provider types (`LanguageModel`, etc.) | `packages/runtime/src/providers/types.ts` |

## The shared pattern

DeepSeek is the canonical example. The whole file is about 45 lines.

```ts
// packages/runtime/src/providers/deepseek-provider.ts

import {
  OpenAICompatProvider,
  type OpenAICompatProviderOptions
} from "./openai-compat-provider.js";                         // (1) inherit chat, streaming, tools
import type { LanguageModel } from "./types.js";

const DEEPSEEK_BASE_URL = "https://api.deepseek.com/v1";     // (2) provider's OpenAI-compatible base

export class DeepSeekProvider extends OpenAICompatProvider {
  // (3) requiredSecrets() names the settings key the registry resolves at call time
  static override requiredSecrets(): string[] {
    return ["DEEPSEEK_API_KEY"];
  }

  constructor(
    secrets: { DEEPSEEK_API_KEY?: string },
    options: OpenAICompatProviderOptions = {}               // (4) fetchFn, client, compatClient for tests
  ) {
    const apiKey = secrets.DEEPSEEK_API_KEY;
    if (!apiKey) {
      throw new Error("DEEPSEEK_API_KEY is required");
    }

    // (5) providerId labels spans and model objects; baseURL is the chat endpoint root
    super(
      { providerId: "deepseek", apiKey, baseURL: DEEPSEEK_BASE_URL },
      options
    );
  }

  // (6) export the provider-specific key to Docker/subprocess environments
  override getContainerEnv() {
    return { DEEPSEEK_API_KEY: this.apiKey };
  }

  // (7) true when the API supports function/tool calling; override per-model if mixed
  override async hasToolSupport(_model: string): Promise<boolean> {
    return true;
  }

  // (8) GET <baseURL>/models, mapped to LanguageModel rows tagged with providerId.
  // A failed request is logged and answers [] so one broken provider does not block the model menu.
  override async getAvailableLanguageModels(): Promise<LanguageModel[]> {
    return this.listCompatModels();
  }
}
```

The config object also takes `defaultHeaders`, sent on every chat request and `/models` fetch. `OpenAICompatProvider` extends `OpenAIProvider`, so image, ASR, TTS, and embedding surfaces are inherited. Those return empty lists unless the subclass declares its own catalog (see `servesOpenAICatalog()` in the [OpenAI guide](openai.md)).

Groq, Mistral, Cerebras, Moonshot, and Alibaba Cloud follow this pattern. Differences:

- **Alibaba Cloud** reads `DASHSCOPE_API_KEY`. The base URL defaults to the international DashScope endpoint, `https://dashscope-intl.aliyuncs.com/compatible-mode/v1`. A key from another region needs `DASHSCOPE_BASE_URL` set to that region's `/compatible-mode/v1` URL. `hasToolSupport` returns `false` for families DashScope excludes from function calling (`qwen-math`, `qvq`, `qwen-vl-ocr`, `qwen-mt`, audio, TTS, and embedding ids). The provider sends `max_tokens` in place of `max_completion_tokens`.
- **Groq** annotates request failures with a token estimate and detects context-exceeded errors (`groq-request.ts`).
- **Moonshot** reads `KIMI_API_KEY`, targets `https://api.moonshot.ai/v1` (or `https://api.moonshot.cn/v1` with `KIMI_REGION=china`), and fetches `/models` itself.
- **Sarvam AI** reads `SARVAM_API_KEY`, targets `https://api.sarvam.ai/v2`, and sends the key both as a Bearer token and in the `api-subscription-key` header. It sends `max_tokens` in place of `max_completion_tokens` and adds its own Bulbul TTS and Saaras ASR methods. See [Sarvam AI](../../providers.md#sarvam-ai).
- **OpenRouter** sends attribution headers (`HTTP-Referer`, `X-Title`) through `defaultHeaders`. It adds image, video, TTS, ASR, and embedding methods, and `hasToolSupport` returns `false` for ids containing `o1` or `o3`.
- **Requesty** sends the same attribution headers and builds its model list from `/models/managed` followed by `/models`, keeping only rows whose `api` is `"chat"`. It reads `supports_tool_calling` per model, and only an explicit `false` disables tools.
- **Opper** builds its model list from `/models?type=pool` followed by `/models`, keeping only rows whose `opper.type` is `"llm"`. It reads `opper.capabilities` per model, and only a listed model without `tools` disables tools.
- **API Route** reads `/models` once and keeps rows whose `supported_endpoint_types` include `openai`, plus rows without endpoint metadata. The shared `classifyListedModel` helper excludes image/video entries by metadata or ID, even when their endpoint types also include `openai`. Bare chat IDs are preserved.
- **Cheaper Inference** reads `/models` once and keeps rows whose `type` is `"text"`, which drops the image and video rows the same listing returns. It returns `true` for tool support on every model.
- **Runcrate** reads `/models` once and keeps rows whose `input_modalities` and `output_modalities` both include `text`; a row without modality metadata goes through `classifyListedModel`. It reads `supported_features` per model, and only a listed model without `tools` disables tools. `getContextWindow` answers the row's `context_length`.
- **Standard Compute** reads `/models` once and keeps the rows the shared `classifyListedModel` helper judges to be language models, using `architecture.output_modalities` when a row has it. The routed `StandardCompute` row has no modality metadata and stays. It reads `supported_parameters` per model, and only a listed model without `tools` disables tools. `getContextWindow` answers the row's `context_length`, and the picker shows `display_name` when present.
- **MartLLM** (formerly UberLLM) reads `/models` once and keeps the rows the shared `classifyListedModel` helper judges to be language models, using `architecture.output_modalities`. It reads `supported_parameters` per model, and only a listed model without `tools` disables tools. `getContextWindow` answers the row's `context_length`, and the picker shows `display_name` when present. It also declares `text_to_image`: image models come from `/models?type=image` (rows whose `endpoints` include `/v1/images/generations`), and `textToImage` posts to `/images/generations` with `response_format: "b64_json"`.
- **Morse** reads `/models` once and keeps the rows the shared `classifyListedModel` helper judges to be language models. It reads `supported_parameters` per model, and only a listed model without `tools` disables tools. `getContextWindow` answers the largest `tiers[].context_tokens` of the row, and the picker shows `label` when present.
- **Atlara** reads `/models` once and keeps the rows the shared `classifyListedModel` helper judges to be language models, dropping embedding and speech-to-text ids. Its rows carry no tool or context metadata, so tools stay on and `getContextWindow` answers `null`. The picker shows `display_name` when present.
- **bf16.ai** reads `/models` once and keeps the rows the shared `classifyListedModel` helper judges to be language models, using `output_modalities` when present. Tool support reads `supports_tools` when boolean and falls back to `supported_parameters` containing `tools`, defaulting to `true`. `getContextWindow` answers `context_length` (falling back to `context_window`), and the picker shows `name` when present.
- **Kunavo** keeps rows where `kunavo.endpoint` is `chat`. It checks `kunavo.capabilities` for `function` to enable tool calls and reads `context_length`, falling back to `kunavo.context_window`. See the [model schema](https://kunavo.com/openapi.json).
- **TrustedRouter** reads `/models` once and keeps the rows whose `trustedrouter.supports_chat` is `true`, falling back to the shared `classifyListedModel` helper for a row without that field. It reads `supported_parameters` per model, and only a listed model without `tools` disables tools. `getContextWindow` answers the row's `context_length`, and the picker shows `name` when present. Requests carry `HTTP-Referer` and `X-Title`, like OpenRouter's.
- **AIGROW** reads `/models` once and keeps the rows the shared `classifyListedModel` helper judges to be language models, using `architecture.output_modalities`. Tool support reads `supported_parameters`, `getContextWindow` answers `context_length`, and the picker shows `name` when present.
- **Sidehop** reads `/models` once and keeps the rows served on `/v1/chat/completions`, dropping the decisions model. A row whose `supported_parameters` lacks `tools` disables tools for that model. `getContextWindow` answers `context_length`, and the picker shows the model id.
- **QuickSilver Pro** reads `/models` once and keeps the rows whose `supported_apis` include `chat.completions`, which drops the image, speech and decision models the same listing returns; a row without that field goes through `classifyListedModel`. Every chat model takes tools, so tool support is always `true`. `getContextWindow` answers `context_length`, and the picker shows the model id.

## Add a brand-new OpenAI-compatible provider

### Step 1 — Add the provider ID to `@nodetool-ai/protocol`

Open `packages/protocol/src/api-types.ts` and add a key to `PROVIDER_IDS`:

```ts
// packages/protocol/src/api-types.ts

export const PROVIDER_IDS = {
  // ... existing entries ...
  ACME: "acme",                   // wire id — used in model objects, spans, settings
} as const;
```

Add the ID here first, then register the provider in `@nodetool-ai/runtime`'s provider index.

Build the protocol package so downstream packages see the new constant:

```bash
cd packages/protocol && npm run build
```

### Step 2 — Write `acme-provider.ts`

Create `packages/runtime/src/providers/acme-provider.ts`. Copy the DeepSeek template above and substitute:

| Placeholder | Replace with |
|-------------|--------------|
| `DeepSeek` | `Acme` |
| `DEEPSEEK_API_KEY` | `ACME_API_KEY` |
| `DEEPSEEK_BASE_URL` / `https://api.deepseek.com/v1` | ACME's base URL |
| `"deepseek"` (the wire id string) | `"acme"` |

If the provider's `/models` response uses a different shape (not `{ data: [{ id, name }] }`), replace `listCompatModels()` with your own parser. `fetchCompatModelRows(url)` returns the raw rows when you need vendor fields.

If the provider does not support tool calling for some or all models, implement `hasToolSupport` to return `false` where appropriate (see the OpenRouter implementation for a model-name heuristic).

### Step 3 — Export and register in `packages/runtime/src/providers/index.ts`

Two lines:

```ts
// near the other thin-provider imports
import { AcmeProvider } from "./acme-provider.js";

// near the other exports
export { AcmeProvider };
```

And one `registerBuiltinProvider` call in the registration block, before the local-only `if (!_cloudProfile)` section:

```ts
registerBuiltinProvider(PROVIDER_IDS.ACME, AcmeProvider, { ACME_API_KEY: "" });
```

The empty string for `ACME_API_KEY` is intentional. It forces the registry to resolve the key from the DB or env on every `getProvider()` call rather than baking a stale value at module load.

## Adjust an existing provider's models

### Chat models are fetched dynamically — no change needed

A new upstream chat model appears in the model picker on the next call to `getAvailableLanguageModels()`. This includes Moonshot, which fetches `GET https://api.moonshot.ai/v1/models` live.

### Tool-support overrides

`hasToolSupport(model: string)` controls whether the UI offers tool/function calling for a given model. Groq, Mistral, Cerebras, DeepSeek, Moonshot, Cheaper Inference, and QuickSilver Pro return `true` unconditionally. API Route does not override it and inherits `OpenAIProvider`, which returns `false` for ids starting with `o1` or `o3`. OpenRouter, Alibaba Cloud, Requesty, Opper, Runcrate, Standard Compute, MartLLM, Morse, Atlara, bf16.ai, Kunavo, TrustedRouter, AIGROW, and Sidehop decide per model. OpenRouter checks the model id:

```ts
// packages/runtime/src/providers/openrouter-provider.ts
override async hasToolSupport(model: string): Promise<boolean> {
  const lower = model.toLowerCase();
  if (lower.includes("o1") || lower.includes("o3")) return false;
  return true;
}
```

Apply the same pattern to any other provider where some models lack tool support.

### Embedding models (Mistral)

Mistral is the only provider here that subclasses `OpenAICompatProvider` and also lists embeddings (OpenRouter lists embeddings from its own catalog). The model list is static (one entry, `mistral-embed`) and lives in `getAvailableEmbeddingModels()` in `packages/runtime/src/providers/mistral-provider.ts`. To add an embedding model, append to that array.

### Cohere — embeddings-only, different base class

Cohere subclasses `BaseProvider` directly, not `OpenAICompatProvider`. It has no chat support. Its embedding model list is the static `COHERE_EMBEDDING_MODELS` array at the top of `packages/runtime/src/providers/cohere-provider.ts`. Append there to add a new Cohere embedding model.

## Verify

After any change:

**1. Build protocol if you changed `api-types.ts`.**

```bash
cd packages/protocol && npm run build
```

**2. Type-check.**

```bash
npm run typecheck
```

**3. Confirm the provider returns models** (needs the API key in secrets or env).

```bash
npm run dev:nodetool -- models by-provider acme --kind llm
```

Or run a single chat to exercise the full path:

```bash
npm run dev:chat -- --provider acme --model <model-id>
```

**4. Single-node smoke test** (chat node via the provider).

```bash
npm run dev:nodetool -- node run nodetool.agents.Agent \
  --props '{"prompt":"hello","model":{"type":"language_model","provider":"acme","id":"<model-id>"}}'
```

**5. Affected tests, lint, and the harness gate.**

```bash
npm run test:affected
npm run lint
npm run dev:nodetool -- harness gate --base origin/main
```
