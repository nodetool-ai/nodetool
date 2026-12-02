#version 440
#extension GL_GOOGLE_include_directive : require
#include "pbr_scene.glsl"

layout(std140, binding = 8) uniform Pass { mat4 matrix; } pass;

layout(location = 0) in vec3 position;
layout(location = 2) in vec2 uv;
layout(location = 3) in vec4 color;
layout(location = 4) in vec4 instanceCol0;
layout(location = 5) in vec4 instanceCol1;
layout(location = 6) in vec4 instanceCol2;
layout(location = 7) in vec4 instanceCol3;

layout(location = 2) out vec2 texcoord;
layout(location = 3) out float vertexAlpha;

void main() {
  mat4 instanceModel =
      mat4(instanceCol0, instanceCol1, instanceCol2, instanceCol3);
  texcoord = uv;
  vertexAlpha = color.a;
  gl_Position = pass.matrix * instanceModel * vec4(position, 1.0);
}
