---
layout: page
title: "Nano Banana 3 Edit"
node_type: "gemini.nano_banana_3.Edit"
namespace: "gemini.nano_banana_3"
---

**Type:** `gemini.nano_banana_3.Edit`

**Namespace:** `gemini.nano_banana_3`

## Description

Edit images with Nano Banana 3 from a prompt. The first image is the one to change and the rest are references. A mask limits the edit to its white area.
    {...}, edit, inpainting, image-to-image

## Properties

| Property | Type | Description | Default |
|----------|------|-------------|---------|
| provider | `enum` | Where to run Nano Banana 3: the Gemini API (GEMINI_API_KEY), Vertex AI (your Google Cloud project) or fal (FAL_API_KEY). | - |
| thinking_level | `enum` | How much the model reasons before drawing. Higher is slower and follows complex instructions better. | `default` |
| aspect_ratio | `enum` | The shape of the output image. | `1:1` |
| resolution | `enum` | The output size tier. 8K costs about ten times 1K. | `1K` |
| seed | `int` | Fixes the random seed for repeatable results. -1 picks one at random. | `-1` |
| images | `list[image]` | The image to edit first, then up to 13 reference images. | `[]` |
| prompt | `str` | The change to make. | `` |
| mask | `image` | Optional. White marks the area to change, black the area to keep. | - |

## Outputs

| Output | Type | Description |
|--------|------|-------------|
| output | `image` |  |

## Related Nodes

Browse other nodes in the [gemini.nano_banana_3](./) namespace.
