#version 440

layout(location = 0) in vec2 uv;
layout(location = 0) out vec4 fragAo;

layout(std140, binding = 0) uniform GtaoParams {
  mat4 correction;
  vec4 resolution; // width, height, invWidth, invHeight
  vec4 proj;       // tanHalfFovX, tanHalfFovY, near, far
  vec4 settings;   // radius, strength, falloffStart, depthIsLinear
  vec4 backend;    // isYUpInFramebuffer, 0, 0, 0
} gtao;

layout(binding = 1) uniform sampler2D rawAoMap;
layout(binding = 2) uniform sampler2D depthMap;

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

void main() {
  vec2 invRes = gtao.resolution.zw;
  vec2 uvMin = 0.5 * invRes;
  vec2 uvMax = vec2(1.0) - uvMin;
  vec2 texUv = clamp(gl_FragCoord.xy * invRes, uvMin, uvMax);

  float rawC = texture(depthMap, texUv).r;
  float centerZ = linearizeDepth(rawC);
  if (isBackground(rawC, centerZ)) {
    fragAo = vec4(1.0);
    return;
  }

  float centerAo = sanitizeUnit(texture(rawAoMap, texUv).r);
  float depthScale = max(centerZ * 0.04, 0.02);

  float sum = 0.0;
  float weightSum = 0.0;

  for (int dy = -2; dy <= 2; ++dy) {
    for (int dx = -2; dx <= 2; ++dx) {
      vec2 sampleUv = clamp(texUv + vec2(float(dx), float(dy)) * invRes, uvMin, uvMax);
      float rawS = texture(depthMap, sampleUv).r;
      float sampleZ = linearizeDepth(rawS);
      if (isBackground(rawS, sampleZ)) {
        continue;
      }
      float spatialW = exp(-float(dx * dx + dy * dy) / 4.5);
      float depthDiff = abs(sampleZ - centerZ) / depthScale;
      float depthW = exp(-depthDiff * depthDiff);
      float w = spatialW * depthW;
      sum += sanitizeUnit(texture(rawAoMap, sampleUv).r) * w;
      weightSum += w;
    }
  }

  float ao = weightSum > 1e-5 ? (sum / weightSum) : centerAo;
  ao = sanitizeUnit(ao);
  fragAo = vec4(ao, ao, ao, 1.0);
}
