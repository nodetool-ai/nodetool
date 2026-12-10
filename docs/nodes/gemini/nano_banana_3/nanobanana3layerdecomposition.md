---
layout: page
title: "Nano Banana 3 Layer Decomposition"
node_type: "gemini.nano_banana_3.LayerDecomposition"
namespace: "gemini.nano_banana_3"
---

**Type:** `gemini.nano_banana_3.LayerDecomposition`

**Namespace:** `gemini.nano_banana_3`

## Description

Split an image into full-canvas layers with Nano Banana 3, background first, each with transparency.
    {...}, layers, decomposition, separate, psd

## Properties

| Property | Type | Description | Default |
|----------|------|-------------|---------|
| provider | `enum` | Where to run Nano Banana 3: the Gemini API (GEMINI_API_KEY), Vertex AI (your Google Cloud project) or fal (FAL_API_KEY). | - |
| thinking_level | `enum` | How much the model reasons before drawing. Higher is slower and follows complex instructions better. | `default` |
| image | `image` | The image to split. | - |
| layers | `list[str]` | Optional names of the layers to extract, bottom to top, such as background, person, text. Overrides the layer count. | `[]` |
| num_layers | `int` | How many layers to make when no names are given. | `4` |
| prompt | `str` | Optional extra instructions. | `` |

## Outputs

| Output | Type | Description |
|--------|------|-------------|
| layers | `list[image]` |  |

## Related Nodes

Browse other nodes in the [gemini.nano_banana_3](./) namespace.
