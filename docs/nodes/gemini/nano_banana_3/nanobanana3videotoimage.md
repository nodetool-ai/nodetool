---
layout: page
title: "Nano Banana 3 Video To Image"
node_type: "gemini.nano_banana_3.VideoToImage"
namespace: "gemini.nano_banana_3"
---

**Type:** `gemini.nano_banana_3.VideoToImage`

**Namespace:** `gemini.nano_banana_3`

## Description

Make an image from what happens in a video with Nano Banana 3, such as a key moment, a storyboard or a summary poster.
    {...}, video-to-image, frame, storyboard, thumbnail

## Properties

| Property | Type | Description | Default |
|----------|------|-------------|---------|
| provider | `enum` | Where to run Nano Banana 3: the Gemini API (GEMINI_API_KEY), Vertex AI (your Google Cloud project) or fal (FAL_API_KEY). | - |
| thinking_level | `enum` | How much the model reasons before drawing. Higher is slower and follows complex instructions better. | `default` |
| aspect_ratio | `enum` | The shape of the output image. | `1:1` |
| resolution | `enum` | The output size tier. 8K costs about ten times 1K. | `1K` |
| seed | `int` | Fixes the random seed for repeatable results. -1 picks one at random. | `-1` |
| video | `video` | The video to read. | `{"type":"video","uri":"","asset_id":null,"data"...` |
| prompt | `str` | The image to make from the video. | `` |
| images | `list[image]` | Optional images to guide the style or subject. | `[]` |

## Outputs

| Output | Type | Description |
|--------|------|-------------|
| output | `image` |  |

## Related Nodes

Browse other nodes in the [gemini.nano_banana_3](./) namespace.
