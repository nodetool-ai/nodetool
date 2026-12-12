#version 440
#extension GL_GOOGLE_include_directive : require
#include "pbr_scene.glsl"
#include "pbr_skinning.glsl"
#include "cofactor_normal.glsl"

layout(location = 0) in vec3 position;
layout(location = 1) in vec3 normal;
layout(location = 2) in vec2 uv;
layout(location = 3) in vec4 color;
layout(location = 4) in vec4 joints;
layout(location = 5) in vec4 weights;

layout(location = 0) out vec3 worldPosition;
layout(location = 1) out vec3 worldNormal;
layout(location = 2) out vec2 texcoord;
layout(location = 3) out vec4 vertexColor;

void main() {
  vec3 skinnedPosition = position;
  vec3 skinnedNormal = normal;
  vec4 r0, r1, r2;
  if (blendSkinRows(joints, weights, r0, r1, r2)) {
    skinnedPosition = skinPosition(r0, r1, r2, position);
    skinnedNormal = cofactorNormal(vec3(r0.x, r1.x, r2.x), vec3(r0.y, r1.y, r2.y),
                                   vec3(r0.z, r1.z, r2.z), normal, normal);
  }

  vec4 world = material.model * vec4(skinnedPosition, 1.0);
  worldPosition = world.xyz;
  vec3 wn = mat3(material.normalMatrix) * skinnedNormal;
  float wnLenSq = dot(wn, wn);
  worldNormal =
      wnLenSq > 1e-20 ? wn * inversesqrt(wnLenSq) : vec3(0.0, 1.0, 0.0);
  texcoord = uv;
  vertexColor = color;
  gl_Position = scene.viewProjection * world;
}
