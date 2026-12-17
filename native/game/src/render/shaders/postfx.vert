#version 440
#extension GL_GOOGLE_include_directive : require
layout(location=0) in vec3 position;
layout(location=1) in vec2 uv;
layout(location=0) out vec2 vUv;
#include "postfx_uniforms.glsl"
void main(){vUv=uv;gl_Position=clipCorrection*vec4(position,1.0);}
