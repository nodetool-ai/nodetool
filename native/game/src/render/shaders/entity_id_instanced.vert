#version 440
layout(std140, binding = 0) uniform PrepassScene {
  mat4 viewProjection;
} prepassScene;
layout(location = 0) in vec3 position;
layout(location = 2) in vec2 uv;
layout(location = 3) in vec4 color;
layout(location = 4) in vec4 instanceCol0;
layout(location = 5) in vec4 instanceCol1;
layout(location = 6) in vec4 instanceCol2;
layout(location = 7) in vec4 instanceCol3;
layout(location = 8) in uint instanceEntityId;
layout(location = 0) out vec2 texcoord;
layout(location = 1) out float vertexAlpha;
layout(location = 2) flat out uint entityId;
void main() {
  mat4 instanceModel =
      mat4(instanceCol0, instanceCol1, instanceCol2, instanceCol3);
  texcoord = uv;
  vertexAlpha = color.a;
  entityId = instanceEntityId;
  gl_Position = prepassScene.viewProjection * instanceModel * vec4(position, 1.0);
}
