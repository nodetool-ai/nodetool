---
layout: page
title: "Nano Banana 3 Segment"
node_type: "gemini.nano_banana_3.Segment"
namespace: "gemini.nano_banana_3"
---

**Type:** `gemini.nano_banana_3.Segment`

**Namespace:** `gemini.nano_banana_3`

## Description

Cut named objects out of an image with Nano Banana 3. Returns a transparent cutout and a mask for each object.
    {...}, segment, cutout, mask, remove background

## Properties

| Property | Type | Description | Default |
|----------|------|-------------|---------|
| provider | `enum` | Where to run Nano Banana 3: the Gemini API (GEMINI_API_KEY), Vertex AI (your Google Cloud project) or fal (FAL_API_KEY). | - |
| thinking_level | `enum` | How much the model reasons before drawing. Higher is slower and follows complex instructions better. | `default` |
| image | `image` | The image to cut objects from. | - |
| objects | `list[str]` | The objects to cut out, one cutout each, such as mug, spoon. Empty cuts out the main subject, or the object marked in the marked image. | `[]` |
| marked_image | `image` | Optional copy of the image with a box, circle or arrow drawn on the object to cut out. | - |
| placement | `enum` | Original keeps each cutout where it sits in the source. Centered puts it in the middle of the canvas. | `original` |
| prompt | `str` | Optional extra instructions. | `` |

## Outputs

| Output | Type | Description |
|--------|------|-------------|
| cutouts | `list[image]` |  |
| masks | `list[image]` |  |
| labels | `list[str]` |  |

## Related Nodes

Browse other nodes in the [gemini.nano_banana_3](./) namespace.
