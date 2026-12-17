#version 440
#extension GL_GOOGLE_include_directive : require
#define PBR_WRITE_LINEAR_DEPTH
#define PBR_SAMPLE_GTAO
#include "pbr_fragment.glsl"
