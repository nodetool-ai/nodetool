#version 440
#extension GL_GOOGLE_include_directive : require

layout(std140, binding = 0) uniform PrepassScene {
  mat4 viewProjection;
} prepassScene;
layout(std140, binding = 1) uniform PrepassDraw {
  mat4 model;
  uvec4 entityInfo;
  vec4 alphaParams;
} prepassDraw;

#include "pbr_skinning.glsl"

layout(location = 0) in vec3 position;
layout(location = 2) in vec2 uv;
layout(location = 3) in vec4 color;
layout(location = 4) in vec4 joints;
layout(location = 5) in vec4 weights;

layout(location = 0) out vec2 texcoord;
layout(location = 1) out float vertexAlpha;
layout(location = 2) flat out uint entityId;

void main() {
  vec3 skinnedPosition = position;
  vec4 r0, r1, r2;
  if (blendSkinRows(joints, weights, r0, r1, r2)) {
    skinnedPosition = skinPosition(r0, r1, r2, position);
  }

  texcoord = uv;
  vertexAlpha = color.a;
  entityId = prepassDraw.entityInfo.x;
  gl_Position = prepassScene.viewProjection * prepassDraw.model *
                vec4(skinnedPosition, 1.0);
}
