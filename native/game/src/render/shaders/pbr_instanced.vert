#version 440
#extension GL_GOOGLE_include_directive : require
#include "pbr_scene.glsl"
#include "cofactor_normal.glsl"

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
  worldNormal = cofactorNormal(instanceCol0.xyz, instanceCol1.xyz, instanceCol2.xyz,
                               normal, vec3(0.0, 1.0, 0.0));
  texcoord = uv;
  vertexColor = color;
  gl_Position = scene.viewProjection * world;
}
