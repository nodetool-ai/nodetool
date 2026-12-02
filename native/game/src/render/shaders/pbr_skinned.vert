#version 440
#extension GL_GOOGLE_include_directive : require
#include "pbr_scene.glsl"

const int MAX_GPU_JOINTS = 128;

layout(std140, binding = 10) uniform SkinPalette {
  vec4 rows[MAX_GPU_JOINTS * 3];
} skinPalette;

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
  int i0 = clamp(int(joints.x + 0.5), 0, MAX_GPU_JOINTS - 1) * 3;
  int i1 = clamp(int(joints.y + 0.5), 0, MAX_GPU_JOINTS - 1) * 3;
  int i2 = clamp(int(joints.z + 0.5), 0, MAX_GPU_JOINTS - 1) * 3;
  int i3 = clamp(int(joints.w + 0.5), 0, MAX_GPU_JOINTS - 1) * 3;

  float weightSum = weights.x + weights.y + weights.z + weights.w;
  vec3 skinnedPosition = position;
  vec3 skinnedNormal = normal;
  if (weightSum > 1e-6) {
    vec4 r0 = skinPalette.rows[i0] * weights.x +
              skinPalette.rows[i1] * weights.y +
              skinPalette.rows[i2] * weights.z +
              skinPalette.rows[i3] * weights.w;
    vec4 r1 = skinPalette.rows[i0 + 1] * weights.x +
              skinPalette.rows[i1 + 1] * weights.y +
              skinPalette.rows[i2 + 1] * weights.z +
              skinPalette.rows[i3 + 1] * weights.w;
    vec4 r2 = skinPalette.rows[i0 + 2] * weights.x +
              skinPalette.rows[i1 + 2] * weights.y +
              skinPalette.rows[i2 + 2] * weights.z +
              skinPalette.rows[i3 + 2] * weights.w;

    vec4 p = vec4(position, 1.0);
    skinnedPosition = vec3(dot(r0, p), dot(r1, p), dot(r2, p));

    // Cofactor of upper-left 3x3 skin matrix transforms normals accurately
    // under non-uniform scale without a 4x4 matrix inversion.
    vec3 c0 = vec3(r0.x, r1.x, r2.x);
    vec3 c1 = vec3(r0.y, r1.y, r2.y);
    vec3 c2 = vec3(r0.z, r1.z, r2.z);
    vec3 cof0 = cross(c1, c2);
    vec3 cof1 = cross(c2, c0);
    vec3 cof2 = cross(c0, c1);
    float det = dot(c0, cof0);
    vec3 n = mat3(cof0, cof1, cof2) * normal;
    if (det < 0.0) {
      n = -n;
    }
    float nLenSq = dot(n, n);
    if (nLenSq > 1e-20) {
      skinnedNormal = n * inversesqrt(nLenSq);
    } else {
      vec3 fallbackN = mat3(c0, c1, c2) * normal;
      float fLenSq = dot(fallbackN, fallbackN);
      skinnedNormal =
          fLenSq > 1e-20 ? fallbackN * inversesqrt(fLenSq) : normal;
    }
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
