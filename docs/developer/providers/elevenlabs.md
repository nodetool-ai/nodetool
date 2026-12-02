---
layout: page
title: "ElevenLabs: Add Models & Nodes"
description: "How to add ElevenLabs TTS models, voices, and nodes to NodeTool — with exact paths, code snippets, and a verification checklist."
---

> **Runs:** cloud. **Needs:** `ELEVENLABS_API_KEY`. The provider constructor throws `ELEVENLABS_API_KEY is required` without it. The realtime nodes throw `ELEVENLABS_API_KEY is not configured`.
{: .callout-note}

Adding a model id takes two edits, one in the provider and one in the node enum:

```ts
// packages/runtime/src/providers/elevenlabs-provider.ts
const MODELS: Array<{ id: string; name: string }> = [
  { id: "eleven_v3", name: "Eleven v3" },
  // …
];
// packages/elevenlabs-nodes/src/nodes/text-to-speech.ts: @prop model_id values: ["eleven_v3", …]
```

1. To add a voice, add one entry to `ELEVENLABS_VOICE_ID_MAP` in `packages/runtime/src/providers/elevenlabs-voices.ts`.
2. To add a node, create `packages/elevenlabs-nodes/src/nodes/<name>.ts`, export a `readonly NodeClass[]`, and add it to `src/index.ts`.
3. Run `npm run build:packages` (required, this package loads from `dist/`), then `npm run test:affected`, `npm run typecheck`, and `npm run lint`.

## Where things live

| What | Path |
|------|------|
| Provider (TTS, voice list, model list) | `packages/runtime/src/providers/elevenlabs-provider.ts` |
| Shared voice/key helpers | `packages/elevenlabs-nodes/src/elevenlabs-base.ts` |
| Node package entry | `packages/elevenlabs-nodes/src/index.ts` |
| TTS node | `packages/elevenlabs-nodes/src/nodes/text-to-speech.ts` |
| STT node | `packages/elevenlabs-nodes/src/nodes/speech-to-text.ts` |
| Realtime TTS node (WebSocket) | `packages/elevenlabs-nodes/src/nodes/realtime-tts.ts` |
| Realtime STT node (WebSocket) | `packages/elevenlabs-nodes/src/nodes/realtime-stt.ts` |
| Standard voice picker node | `packages/elevenlabs-nodes/src/nodes/standard-voice.ts` |
| Provider registration | `packages/runtime/src/providers/index.ts` (`registerBuiltinProvider(PROVIDER_IDS.ELEVENLABS, ...)`) |
| Node tests | `packages/elevenlabs-nodes/tests/` |


## How ElevenLabs models and nodes are defined

### Models

Models are **static arrays**, not fetched at runtime. Two separate places hold them:

The provider's `MODELS` array in `elevenlabs-provider.ts` drives what `getAvailableTTSModels()` returns to the unified TTS picker. Each node's (`text-to-speech.ts`, `realtime-tts.ts`) `model_id` prop carries its own `values` enum that controls the workflow UI. The snippets under "Add a model to an existing node" show both.

The two lists are independent and not identical. The node's `model_id` enum also carries the speech-to-speech models `eleven_multilingual_sts_v2` and `eleven_english_sts_v2`, which the provider omits. Keep them in sync when adding a TTS model.

### Voices

Voices are also static. The map lives in `packages/runtime/src/providers/elevenlabs-voices.ts`, which `@nodetool-ai/runtime` exports. The provider lists its names in `getAvailableTTSModels()`, and `packages/elevenlabs-nodes/src/elevenlabs-base.ts` re-exports it as `VOICE_ID_MAP` and `VOICE_NAMES` for the `StandardVoice` node enum.

The map holds the voices ElevenLabs suggests as [replacements for its Default voices](https://elevenlabs.io/docs/help-center/product/voices/my-voices/what-are-default-voices), which it retires on December 31, 2026. `resolveElevenLabsVoiceId` turns a voice name into its id, maps a retired Default voice name or id (`Aria`, `9BWtsMINqrJLrRacOk9x`) to its replacement, and passes any other value through as an id. Saved graphs keep working because the provider and the realtime node resolve every voice id this way. The `TextToSpeech` node's `voice_id` prop is a plain string that defaults to the Elara id, so it accepts any ElevenLabs voice id.

### Nodes

Each node file exports a `readonly NodeClass[]` named `<CATEGORY>_NODES`. `src/index.ts` spreads them all into `ELEVENLABS_NODES` and `registerElevenLabsNodes()` calls `registry.register()` on each.

The package loads from `dist/` (`"main": "dist/index.js"` in `package.json`), so `@prop` decorator changes need a build before they take effect.


## Add a new model or node

### Add a model to an existing node

**Step 1.** Add the model id to `MODELS` in `packages/runtime/src/providers/elevenlabs-provider.ts`:

```ts
const MODELS: Array<{ id: string; name: string }> = [
  { id: "eleven_v3", name: "Eleven v3" },
  { id: "eleven_multilingual_v3", name: "Multilingual v3" },  // new
  // …
];
```

**Step 2.** Add the same id to the `values` array of the `model_id` prop in the relevant node(s). For `TextToSpeechNode` in `packages/elevenlabs-nodes/src/nodes/text-to-speech.ts`:

```ts
@prop({
  type: "enum",
  default: "eleven_monolingual_v1",
  title: "Model",
  values: [
    "eleven_v3",
    "eleven_multilingual_v3",   // new
    "eleven_multilingual_v2",
    // …
  ]
})
declare model_id: any;
```

Repeat for `realtime-tts.ts` if the model supports streaming.

### Add a voice

Add an entry to `ELEVENLABS_VOICE_ID_MAP` in `packages/runtime/src/providers/elevenlabs-voices.ts`:

```ts
export const ELEVENLABS_VOICE_ID_MAP: Readonly<Record<string, string>> = {
  // existing entries …
  NewVoice: "<voice id from the ElevenLabs Voice Library>"
};
```

`ELEVENLABS_VOICE_NAMES` and the node package's `VOICE_NAMES` derive from it, so no other change is needed. Offer only voices ElevenLabs keeps available, such as its Infinity voices. Never add a Default voice.

### Add a node

Nodes do not call the ElevenLabs API directly. They call `callElevenLabs(context, …)` from `elevenlabs-base.ts`, which runs `context.callProviderEndpoint` through the provider. The provider's `callEndpoint` accepts two routes, `"text-to-speech"` and `"speech-to-text"`, and throws for any other. A node for a different ElevenLabs endpoint needs a new route in `callEndpoint` first.

**Step 1.** Create `packages/elevenlabs-nodes/src/nodes/<name>.ts`. This node reuses the `text-to-speech` route with a fixed model:

```ts
import { BaseNode, isRecord, prop } from "@nodetool-ai/node-sdk";
import type { NodeClass } from "@nodetool-ai/node-sdk";
import { callElevenLabs, DEFAULT_VOICE_ID } from "../elevenlabs-base.js";

export class QuickVoiceNode extends BaseNode {
  static readonly nodeType = "elevenlabs.QuickVoice";
  static readonly title = "Quick Voice";
  static readonly description = "Speak text with Flash v2.5.\nelevenlabs, tts";
  static readonly metadataOutputTypes = { output: "audio" };
  static readonly requiredSettings = ["ELEVENLABS_API_KEY"];

  @prop({ type: "str", default: "Hello", title: "Text" })
  declare text: any;

  async process(
    context?: Parameters<BaseNode["process"]>[0]
  ): Promise<Record<string, unknown>> {
    const text = String(this.text ?? "");
    if (!text) throw new Error("Text is required");
    const { output } = await callElevenLabs(context, {
      capability: "text_to_speech",
      model: "eleven_flash_v2_5",
      route: "text-to-speech",
      input: { voice_id: DEFAULT_VOICE_ID, text },
      nodeId: this.__node_id
    });
    const audio = isRecord(output) ? output.data : undefined;
    if (!(audio instanceof Uint8Array)) {
      throw new Error("ElevenLabs returned no audio");
    }
    const base64 = Buffer.from(audio).toString("base64");
    return { output: { type: "audio", data: `data:audio/mpeg;base64,${base64}` } };
  }
}

export const QUICK_VOICE_NODES: readonly NodeClass[] = [QuickVoiceNode];
```

**Step 2.** Register it in `packages/elevenlabs-nodes/src/index.ts`:

```ts
import { QUICK_VOICE_NODES } from "./nodes/quick-voice.js";

export const ELEVENLABS_NODES: readonly NodeClass[] = [
  // existing spreads …
  ...QUICK_VOICE_NODES,  // new
];
```

**Step 3.** Add a test in `packages/elevenlabs-nodes/tests/<name>.test.ts` and a `registry.has("elevenlabs.QuickVoice")` assertion in `tests/registration.test.ts`.

## Verify

```bash
# Build first, because this package loads from dist/
npm run build:packages
npm run typecheck

# Run the elevenlabs-nodes test suite
npm run test --workspace=packages/elevenlabs-nodes

# Smoke-test a node in isolation (no workflow needed)
npm run dev:nodetool -- node run elevenlabs.TextToSpeech \
  --props '{"text":"hello","voice_id":"9BWtsMINqrJLrRacOk9x"}' \
  --no-secrets

# Validate a workflow that uses the node
npm run dev:nodetool -- validate workflow.json

# Affected tests and the harness gate before committing
npm run test:affected
npm run lint
npm run dev:nodetool -- harness gate --base origin/main
```

The `tests/` files assert enum contents through `getDeclaredProperties()`, for example `TextToSpeechNode.getDeclaredProperties().find(p => p.name === "model_id")`. Follow that pattern in new tests.
