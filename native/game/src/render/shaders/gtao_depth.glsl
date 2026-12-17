#ifndef NODETOOL_GTAO_DEPTH
#define NODETOOL_GTAO_DEPTH
// Parameters and depth interpretation shared by the GTAO and denoise passes.
layout(std140, binding = 0) uniform GtaoParams {
  mat4 correction;
  vec4 resolution; // width, height, invWidth, invHeight
  vec4 proj;       // tanHalfFovX, tanHalfFovY, near, far
  vec4 settings;   // radius, strength, falloffStart, depthIsLinear
  vec4 backend;    // isYUpInFramebuffer, 0, 0, 0
} gtao;

// Maps infinities and NaN to 1.0 (no occlusion) and clamps to [0, 1].
float sanitizeUnit(float x) {
  uint bits = floatBitsToUint(x);
  if ((bits & 0x7f800000u) == 0x7f800000u) {
    return 1.0;
  }
  return clamp(x, 0.0, 1.0);
}

float linearizeDepth(float rawD) {
  if (gtao.settings.w > 0.5) {
    return rawD;
  }
  float nearPlane = gtao.proj.z;
  float farPlane = gtao.proj.w;
  return (nearPlane * farPlane) / max(farPlane - rawD * (farPlane - nearPlane), 1e-6);
}

bool isBackground(float rawD, float linearZ) {
  if (gtao.settings.w > 0.5) {
    return linearZ <= gtao.proj.z * 0.5 || linearZ >= gtao.proj.w * 0.999;
  }
  return rawD >= 0.99999;
}
#endif
