#version 440
#extension GL_GOOGLE_include_directive : require
// Single-attachment opaque/decal forward PBR fragment shader (no linear depth output).
#define PBR_SAMPLE_GTAO
#include "pbr_fragment.glsl"
