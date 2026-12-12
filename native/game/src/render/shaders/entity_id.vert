#version 440
layout(std140, binding = 0) uniform PrepassScene {
  mat4 viewProjection;
} prepassScene;
layout(std140, binding = 1) uniform PrepassDraw {
  mat4 model;
  uvec4 entityInfo;
  vec4 alphaParams;
} prepassDraw;
layout(location = 0) in vec3 position;
layout(location = 2) in vec2 uv;
layout(location = 3) in vec4 color;
layout(location = 0) out vec2 texcoord;
layout(location = 1) out float vertexAlpha;
layout(location = 2) flat out uint entityId;
void main() {
  texcoord = uv;
  vertexAlpha = color.a;
  entityId = prepassDraw.entityInfo.x;
  gl_Position =
      prepassScene.viewProjection * prepassDraw.model * vec4(position, 1.0);
}
