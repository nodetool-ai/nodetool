#version 440
#extension GL_GOOGLE_include_directive : require
// Transparent draws write colour only and do not sample GTAO.
#include "pbr_fragment.glsl"
