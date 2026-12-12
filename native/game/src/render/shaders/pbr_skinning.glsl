#ifndef NODETOOL_PBR_SKINNING
#define NODETOOL_PBR_SKINNING
// GPU joint palette shared by the forward, shadow and entity-ID skinned
// vertex shaders. Each joint stores three rows of its 3x4 skin matrix.
const int MAX_GPU_JOINTS = 128;

layout(std140, binding = 10) uniform SkinPalette {
  vec4 rows[MAX_GPU_JOINTS * 3];
} skinPalette;

// Blends the four weighted joint matrices into rows r0..r2. Returns false and
// leaves the rows unset when the weights sum to zero (an unskinned vertex).
bool blendSkinRows(vec4 joints, vec4 weights, out vec4 r0, out vec4 r1, out vec4 r2) {
  int i0 = clamp(int(joints.x + 0.5), 0, MAX_GPU_JOINTS - 1) * 3;
  int i1 = clamp(int(joints.y + 0.5), 0, MAX_GPU_JOINTS - 1) * 3;
  int i2 = clamp(int(joints.z + 0.5), 0, MAX_GPU_JOINTS - 1) * 3;
  int i3 = clamp(int(joints.w + 0.5), 0, MAX_GPU_JOINTS - 1) * 3;

  float weightSum = weights.x + weights.y + weights.z + weights.w;
  if (!(weightSum > 1e-6)) {
    return false;
  }
  r0 = skinPalette.rows[i0] * weights.x +
       skinPalette.rows[i1] * weights.y +
       skinPalette.rows[i2] * weights.z +
       skinPalette.rows[i3] * weights.w;
  r1 = skinPalette.rows[i0 + 1] * weights.x +
       skinPalette.rows[i1 + 1] * weights.y +
       skinPalette.rows[i2 + 1] * weights.z +
       skinPalette.rows[i3 + 1] * weights.w;
  r2 = skinPalette.rows[i0 + 2] * weights.x +
       skinPalette.rows[i1 + 2] * weights.y +
       skinPalette.rows[i2 + 2] * weights.z +
       skinPalette.rows[i3 + 2] * weights.w;
  return true;
}

vec3 skinPosition(vec4 r0, vec4 r1, vec4 r2, vec3 position) {
  vec4 p = vec4(position, 1.0);
  return vec3(dot(r0, p), dot(r1, p), dot(r2, p));
}
#endif
