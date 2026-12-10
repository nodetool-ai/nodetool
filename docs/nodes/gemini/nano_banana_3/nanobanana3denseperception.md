---
layout: page
title: "Nano Banana 3 Dense Perception"
node_type: "gemini.nano_banana_3.DensePerception"
namespace: "gemini.nano_banana_3"
---

**Type:** `gemini.nano_banana_3.DensePerception`

**Namespace:** `gemini.nano_banana_3`

## Description

Make a depth map, a surface normal map or an instance segmentation map of an image with Nano Banana 3.
    {...}, depth, normals, instance segmentation, perception

## Properties

| Property | Type | Description | Default |
|----------|------|-------------|---------|
| provider | `enum` | Where to run Nano Banana 3: the Gemini API (GEMINI_API_KEY), Vertex AI (your Google Cloud project) or fal (FAL_API_KEY). | - |
| thinking_level | `enum` | How much the model reasons before drawing. Higher is slower and follows complex instructions better. | `default` |
| image | `image` | The image to analyse. | - |
| task | `enum` | The map to make. | `metric_depth` |
| target | `str` | For instance segmentation, the kind of object to label, such as car. | `` |
| prompt | `str` | Optional extra instructions. | `` |

## Outputs

| Output | Type | Description |
|--------|------|-------------|
| output | `image` |  |
| description | `str` |  |

## Related Nodes

Browse other nodes in the [gemini.nano_banana_3](./) namespace.
