---
layout: page
title: "Nano Banana 3 Text To Image"
node_type: "gemini.nano_banana_3.TextToImage"
namespace: "gemini.nano_banana_3"
---

**Type:** `gemini.nano_banana_3.TextToImage`

**Namespace:** `gemini.nano_banana_3`

## Description

Generate an image from a prompt with Nano Banana 3, up to 8K, with an optional transparent background.
    {...}, text-to-image, generation

## Properties

| Property | Type | Description | Default |
|----------|------|-------------|---------|
| provider | `enum` | Where to run Nano Banana 3: the Gemini API (GEMINI_API_KEY), Vertex AI (your Google Cloud project) or fal (FAL_API_KEY). | - |
| thinking_level | `enum` | How much the model reasons before drawing. Higher is slower and follows complex instructions better. | `default` |
| aspect_ratio | `enum` | The shape of the output image. | `1:1` |
| resolution | `enum` | The output size tier. 8K costs about ten times 1K. | `1K` |
| seed | `int` | Fixes the random seed for repeatable results. -1 picks one at random. | `-1` |
| prompt | `str` | What the image should show. | `` |

## Outputs

| Output | Type | Description |
|--------|------|-------------|
| output | `image` |  |

## Related Nodes

Browse other nodes in the [gemini.nano_banana_3](./) namespace.
