---
layout: page
title: "Perception Map"
node_type: "nodetool.image.PerceptionMap"
namespace: "nodetool.image"
---

**Type:** `nodetool.image.PerceptionMap`

**Namespace:** `nodetool.image`

## Description

Read a per-pixel map off an image: metric depth, surface normals or an instance segmentation map, using any model with the dense perception task.
    image, depth, normals, normal map, instance segmentation, perception, AI

## Properties

| Property | Type | Description | Default |
|----------|------|-------------|---------|
| model | `image_model` | The dense perception model to use | - |
| image | `image` | The image to analyse | - |
| task | `enum` | Metric depth (distance from the camera), surface normals (RGB = xyz) or instance segmentation (one color per object) | `metric_depth` |
| target | `str` | For instance segmentation, the kind of object to label, such as car | `` |
| prompt | `str` | Optional extra instructions | `` |

## Outputs

| Output | Type | Description |
|--------|------|-------------|
| output | `image` |  |
| description | `str` |  |

## Related Nodes

Browse other nodes in the [nodetool.image](./) namespace.
