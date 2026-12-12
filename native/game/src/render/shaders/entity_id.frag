#version 440
layout(std140, binding = 1) uniform PrepassDraw {
  mat4 model;
  uvec4 entityInfo;
  vec4 alphaParams;
} prepassDraw;
layout(binding = 2) uniform sampler2D baseMap;
layout(location = 0) in vec2 texcoord;
layout(location = 1) in float vertexAlpha;
layout(location = 2) flat in uint entityId;
layout(location = 0) out uint outEntityId;
void main() {
  if (prepassDraw.entityInfo.y != 0u) {
    if (texture(baseMap, texcoord).a * prepassDraw.alphaParams.x * vertexAlpha <
        prepassDraw.alphaParams.y) {
      discard;
    }
  }
  outEntityId = entityId;
}
