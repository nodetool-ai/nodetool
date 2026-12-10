---
layout: page
title: "Nano Banana 3 Upscale"
node_type: "gemini.nano_banana_3.Upscale"
namespace: "gemini.nano_banana_3"
---

**Type:** `gemini.nano_banana_3.Upscale`

**Namespace:** `gemini.nano_banana_3`

## Description

Upscale an image to 2K, 4K or 8K with Nano Banana 3, adding detail. 8K needs an input of at least 2K.
    {...}, upscale, upsample, super resolution

## Properties

| Property | Type | Description | Default |
|----------|------|-------------|---------|
| provider | `enum` | Where to run Nano Banana 3: the Gemini API (GEMINI_API_KEY), Vertex AI (your Google Cloud project) or fal (FAL_API_KEY). | - |
| thinking_level | `enum` | How much the model reasons before drawing. Higher is slower and follows complex instructions better. | `default` |
| image | `image` | The image to upscale. | - |
| resolution | `enum` | The output size tier. | `4K` |

## Outputs

| Output | Type | Description |
|--------|------|-------------|
| output | `image` |  |

## Related Nodes

Browse other nodes in the [gemini.nano_banana_3](./) namespace.
