#version 440
#extension GL_GOOGLE_include_directive : require
#include "pbr_scene.glsl"
#include "pbr_skinning.glsl"

layout(std140, binding = 8) uniform Pass { mat4 matrix; } pass;

layout(location = 0) in vec3 position;
layout(location = 2) in vec2 uv;
layout(location = 3) in vec4 color;
layout(location = 4) in vec4 joints;
layout(location = 5) in vec4 weights;

layout(location = 2) out vec2 texcoord;
layout(location = 3) out float vertexAlpha;

void main() {
  vec3 skinnedPosition = position;
  vec4 r0, r1, r2;
  if (blendSkinRows(joints, weights, r0, r1, r2)) {
    skinnedPosition = skinPosition(r0, r1, r2, position);
  }

  texcoord = uv;
  vertexAlpha = color.a;
  gl_Position = pass.matrix * material.model * vec4(skinnedPosition, 1.0);
}
