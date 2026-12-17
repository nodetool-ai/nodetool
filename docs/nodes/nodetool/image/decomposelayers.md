---
layout: page
title: "Decompose Layers"
node_type: "nodetool.image.DecomposeLayers"
namespace: "nodetool.image"
---

**Type:** `nodetool.image.DecomposeLayers`

**Namespace:** `nodetool.image`

## Description

Split an image into full-canvas layers, background first, each later layer on transparency, using any model with the layer decomposition task.
    image, layers, decomposition, separate, psd, AI

## Properties

| Property | Type | Description | Default |
|----------|------|-------------|---------|
| model | `image_model` | The layer decomposition model to use | - |
| image | `image` | The image to split | - |
| layers | `list[str]` | Optional names of the layers to extract, bottom to top, such as background, person, text. Overrides the layer count. | `[]` |
| num_layers | `int` | How many layers to make when no names are given | `4` |
| prompt | `str` | Optional extra instructions | `` |

## Outputs

| Output | Type | Description |
|--------|------|-------------|
| layers | `list[image]` |  |

## Related Nodes

Browse other nodes in the [nodetool.image](./) namespace.
