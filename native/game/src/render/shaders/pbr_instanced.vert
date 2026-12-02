#version 440
#extension GL_GOOGLE_include_directive : require
#include "pbr_scene.glsl"

layout(location = 0) in vec3 position;
layout(location = 1) in vec3 normal;
layout(location = 2) in vec2 uv;
layout(location = 3) in vec4 color;
layout(location = 4) in vec4 instanceCol0;
layout(location = 5) in vec4 instanceCol1;
layout(location = 6) in vec4 instanceCol2;
layout(location = 7) in vec4 instanceCol3;

layout(location = 0) out vec3 worldPosition;
layout(location = 1) out vec3 worldNormal;
layout(location = 2) out vec2 texcoord;
layout(location = 3) out vec4 vertexColor;

void main() {
  mat4 instanceModel =
      mat4(instanceCol0, instanceCol1, instanceCol2, instanceCol3);
  vec4 world = instanceModel * vec4(position, 1.0);
  worldPosition = world.xyz;

  // Cofactor of the upper-left 3x3 model matrix matches inverse-transpose
  // direction under non-uniform scale and reflection without a 4x4 inversion.
  vec3 c0 = instanceCol0.xyz;
  vec3 c1 = instanceCol1.xyz;
  vec3 c2 = instanceCol2.xyz;
  vec3 cof0 = cross(c1, c2);
  vec3 cof1 = cross(c2, c0);
  vec3 cof2 = cross(c0, c1);
  float det = dot(c0, cof0);
  vec3 wn = mat3(cof0, cof1, cof2) * normal;
  if (det < 0.0) {
    wn = -wn;
  }
  float wnLenSq = dot(wn, wn);
  if (wnLenSq > 1e-20) {
    worldNormal = wn * inversesqrt(wnLenSq);
  } else {
    vec3 fallbackN = mat3(c0, c1, c2) * normal;
    float fLenSq = dot(fallbackN, fallbackN);
    worldNormal =
        fLenSq > 1e-20 ? fallbackN * inversesqrt(fLenSq) : vec3(0.0, 1.0, 0.0);
  }

  texcoord = uv;
  vertexColor = color;
  gl_Position = scene.viewProjection * world;
}
