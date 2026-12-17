#version 440
#extension GL_GOOGLE_include_directive : require

layout(location = 0) in vec2 uv;
layout(location = 0) out vec4 fragAo;

#include "gtao_depth.glsl"

layout(binding = 1) uniform sampler2D rawAoMap;
layout(binding = 2) uniform sampler2D depthMap;

// Spatial Gaussian exp(-d2 / 4.5) indexed by squared kernel distance d2.
const float kSpatialWeight[9] = float[9](
    exp(-0.0 / 4.5), exp(-1.0 / 4.5), exp(-2.0 / 4.5), exp(-3.0 / 4.5), exp(-4.0 / 4.5),
    exp(-5.0 / 4.5), exp(-6.0 / 4.5), exp(-7.0 / 4.5), exp(-8.0 / 4.5));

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
      // The center tap reuses the samples above. Its spatial and depth
      // weights are both exactly one. Keeping it in raster order preserves
      // the summation order.
      if (dx == 0 && dy == 0) {
        sum += centerAo;
        weightSum += 1.0;
        continue;
      }
      vec2 sampleUv = clamp(texUv + vec2(float(dx), float(dy)) * invRes, uvMin, uvMax);
      float rawS = texture(depthMap, sampleUv).r;
      float sampleZ = linearizeDepth(rawS);
      if (isBackground(rawS, sampleZ)) {
        continue;
      }
      float spatialW = kSpatialWeight[dx * dx + dy * dy];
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
