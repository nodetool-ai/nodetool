#version 440

const int MAX_GPU_JOINTS = 128;

layout(std140, binding = 0) uniform PrepassScene {
  mat4 viewProjection;
} prepassScene;
layout(std140, binding = 1) uniform PrepassDraw {
  mat4 model;
  uvec4 entityInfo;
  vec4 alphaParams;
} prepassDraw;
layout(std140, binding = 10) uniform SkinPalette {
  vec4 rows[MAX_GPU_JOINTS * 3];
} skinPalette;

layout(location = 0) in vec3 position;
layout(location = 2) in vec2 uv;
layout(location = 3) in vec4 color;
layout(location = 4) in vec4 joints;
layout(location = 5) in vec4 weights;

layout(location = 0) out vec2 texcoord;
layout(location = 1) out float vertexAlpha;

void main() {
  int i0 = clamp(int(joints.x + 0.5), 0, MAX_GPU_JOINTS - 1) * 3;
  int i1 = clamp(int(joints.y + 0.5), 0, MAX_GPU_JOINTS - 1) * 3;
  int i2 = clamp(int(joints.z + 0.5), 0, MAX_GPU_JOINTS - 1) * 3;
  int i3 = clamp(int(joints.w + 0.5), 0, MAX_GPU_JOINTS - 1) * 3;

  float weightSum = weights.x + weights.y + weights.z + weights.w;
  vec3 skinnedPosition = position;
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
  }

  texcoord = uv;
  vertexAlpha = color.a;
  gl_Position = prepassScene.viewProjection * prepassDraw.model *
                vec4(skinnedPosition, 1.0);
}
