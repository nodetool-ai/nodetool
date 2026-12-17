#version 440
#extension GL_GOOGLE_include_directive : require
precision mediump float;
#include "sky_ibl.glsl"
layout(location=0) in vec2 position;
layout(location=1) in vec2 uv;
layout(location=2) in float faceIndex;
layout(location=0) out vec3 direction;
void main(){direction=skyCubeDirection(uv,int(faceIndex));gl_Position=vec4(position,0,1);}
