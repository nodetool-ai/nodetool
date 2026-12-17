---
layout: page
title: "Generate Layered SVG"
node_type: "nodetool.image.GenerateLayeredSvg"
namespace: "nodetool.image"
---

**Type:** `nodetool.image.GenerateLayeredSvg`

**Namespace:** `nodetool.image`

## Description

Generate an editable SVG with separate layers, live text and embedded images from a prompt, using any model with the SVG layering task.
    image, svg, vector, layers, illustration, AI

## Properties

| Property | Type | Description | Default |
|----------|------|-------------|---------|
| model | `image_model` | The SVG layering model to use | - |
| prompt | `str` | What the SVG should show | `` |
| images | `list[image]` | Optional images the design should follow | `[]` |
| aspect_ratio | `str` | Aspect ratio of the SVG canvas | `1:1` |
| resolution | `str` | Size tier of the canvas and the embedded images | `1K` |

## Outputs

| Output | Type | Description |
|--------|------|-------------|
| output | `svg_element` |  |
| preview | `image` |  |
| description | `str` |  |

## Related Nodes

Browse other nodes in the [nodetool.image](./) namespace.
