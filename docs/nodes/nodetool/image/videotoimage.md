---
layout: page
title: "Video To Image"
node_type: "nodetool.image.VideoToImage"
namespace: "nodetool.image"
---

**Type:** `nodetool.image.VideoToImage`

**Namespace:** `nodetool.image`

## Description

Make an image from what happens in a video, such as a key moment, a storyboard or a poster, using any model with the video-to-image task.
    image, video, video-to-image, frame, storyboard, thumbnail, AI

## Properties

| Property | Type | Description | Default |
|----------|------|-------------|---------|
| model | `image_model` | The video-to-image model to use | - |
| video | `video` | The video to read | `{"type":"video","uri":"","asset_id":null,"data"...` |
| prompt | `str` | The image to make from the video | `` |
| images | `list[image]` | Optional images to guide the style or subject | `[]` |
| aspect_ratio | `str` | Aspect ratio of the output image | `16:9` |
| resolution | `str` | Output resolution (short edge in pixels) | `1K` |

## Outputs

| Output | Type | Description |
|--------|------|-------------|
| output | `image` |  |

## Related Nodes

Browse other nodes in the [nodetool.image](./) namespace.
