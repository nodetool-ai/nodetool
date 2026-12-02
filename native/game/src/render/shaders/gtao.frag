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

layout(binding = 1) uniform sampler2D depthMap;

const float PI = 3.14159265358979323846;
const float HALF_PI = 1.57079632679489661923;
const int kSlices = 4;
const int kSteps = 6;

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

vec3 reconstructViewPos(vec2 texUv, float linearZ) {
  float ndcX = texUv.x * 2.0 - 1.0;
  float ndcY = gtao.backend.x > 0.5 ? (texUv.y * 2.0 - 1.0) : (1.0 - texUv.y * 2.0);
  return vec3(ndcX * gtao.proj.x * linearZ, ndcY * gtao.proj.y * linearZ, -linearZ);
}

float integrateArc(float h, float nAngle, float cosN, float sinN) {
  return -cos(2.0 * h - nAngle) + cosN + 2.0 * h * sinN;
}

void main() {
  vec2 invRes = gtao.resolution.zw;
  vec2 uvMin = 0.5 * invRes;
  vec2 uvMax = vec2(1.0) - uvMin;
  vec2 texUv = clamp(gl_FragCoord.xy * invRes, uvMin, uvMax);

  float rawC = texture(depthMap, texUv).r;
  float linC = linearizeDepth(rawC);
  if (isBackground(rawC, linC)) {
    fragAo = vec4(1.0);
    return;
  }

  vec3 P = reconstructViewPos(texUv, linC);
  vec3 V = normalize(-P);
  float upSign = gtao.backend.x > 0.5 ? 1.0 : -1.0;

  vec2 uvL = clamp(texUv - vec2(invRes.x, 0.0), uvMin, uvMax);
  vec2 uvR = clamp(texUv + vec2(invRes.x, 0.0), uvMin, uvMax);
  vec2 uvD = clamp(texUv - vec2(0.0, upSign * invRes.y), uvMin, uvMax);
  vec2 uvU = clamp(texUv + vec2(0.0, upSign * invRes.y), uvMin, uvMax);

  float rawL = texture(depthMap, uvL).r;
  float rawR = texture(depthMap, uvR).r;
  float rawD = texture(depthMap, uvD).r;
  float rawU = texture(depthMap, uvU).r;

  float linL = linearizeDepth(rawL);
  float linR = linearizeDepth(rawR);
  float linD = linearizeDepth(rawD);
  float linU = linearizeDepth(rawU);

  bool skyL = isBackground(rawL, linL);
  bool skyR = isBackground(rawR, linR);
  bool skyD = isBackground(rawD, linD);
  bool skyU = isBackground(rawU, linU);

  vec3 PL = reconstructViewPos(uvL, linL);
  vec3 PR = reconstructViewPos(uvR, linR);
  vec3 PD = reconstructViewPos(uvD, linD);
  vec3 PU = reconstructViewPos(uvU, linU);

  vec3 dX;
  if (skyL && !skyR) {
    dX = PR - P;
  } else if (skyR && !skyL) {
    dX = P - PL;
  } else {
    dX = (abs(PR.z - P.z) < abs(P.z - PL.z)) ? (PR - P) : (P - PL);
  }

  vec3 dY;
  if (skyD && !skyU) {
    dY = PU - P;
  } else if (skyU && !skyD) {
    dY = P - PD;
  } else {
    dY = (abs(PU.z - P.z) < abs(P.z - PD.z)) ? (PU - P) : (P - PD);
  }

  vec3 rawN = cross(dX, dY);
  float nLen = length(rawN);
  if (nLen < 1e-12) {
    fragAo = vec4(1.0);
    return;
  }
  vec3 N = rawN / nLen;
  if (dot(N, V) < 0.0) {
    N = -N;
  }

  float radius = max(gtao.settings.x, 0.05);
  float projScale = gtao.resolution.y / max(2.0 * gtao.proj.y, 1e-4);
  float screenRadius = clamp((radius * projScale) / max(linC, gtao.proj.z), 2.0, 96.0);
  if (screenRadius < 1.5) {
    fragAo = vec4(1.0);
    return;
  }

  float falloffStart = clamp(gtao.settings.z, 0.0, 0.95);
  float invFalloffRange = 1.0 / max(radius * (1.0 - falloffStart), 1e-4);
  vec3 PBiased = P + N * (0.004 * linC);

  float phiNoise = fract(52.9829189 * fract(dot(gl_FragCoord.xy, vec2(0.06711056, 0.00583715))));
  float stepNoise = fract(dot(gl_FragCoord.xy, vec2(0.25, 0.75)));

  float totalVis = 0.0;
  float totalWeight = 0.0;

  for (int s = 0; s < kSlices; ++s) {
    float phi = (float(s) + phiNoise) * (PI / float(kSlices));
    vec2 omegaCam = vec2(cos(phi), sin(phi));
    vec2 omegaTex = vec2(omegaCam.x, omegaCam.y * upSign) * invRes;

    vec3 dirVec = vec3(omegaCam.x, omegaCam.y, 0.0);
    vec3 orthoDir = dirVec - dot(dirVec, V) * V;
    float orthoLen = length(orthoDir);
    if (orthoLen < 1e-5) {
      continue;
    }
    vec3 tangent = orthoDir / orthoLen;
    vec3 axis = cross(V, tangent);
    vec3 projN = N - axis * dot(N, axis);
    float projNLen = length(projN);
    if (projNLen < 1e-5) {
      continue;
    }

    float cosN = clamp(dot(projN, V) / projNLen, -1.0, 1.0);
    float sinNSign = (dot(projN, tangent) >= 0.0) ? 1.0 : -1.0;
    float nAngle = sinNSign * acos(cosN);
    float sinN = sin(nAngle);

    float h1Min = nAngle - HALF_PI;
    float h2Max = nAngle + HALF_PI;
    float lowCos1 = cos(h1Min);
    float lowCos2 = cos(h2Max);
    float c1 = -1.0;
    float c2 = -1.0;

    for (int j = 1; j <= kSteps; ++j) {
      float t = (float(j) - 0.5 + 0.5 * stepNoise) / float(kSteps);
      float distPx = max(1.0, t * t * screenRadius);

      vec2 uvNeg = texUv - omegaTex * distPx;
      if (uvNeg.x >= 0.0 && uvNeg.x <= 1.0 && uvNeg.y >= 0.0 && uvNeg.y <= 1.0) {
        float rawS = texture(depthMap, uvNeg).r;
        float linS = linearizeDepth(rawS);
        if (!isBackground(rawS, linS)) {
          vec3 delta = reconstructViewPos(uvNeg, linS) - PBiased;
          float dist2 = dot(delta, delta);
          if (dist2 > 1e-6) {
            float dist = sqrt(dist2);
            if (dist < radius) {
              float falloff = clamp((radius - dist) * invFalloffRange, 0.0, 1.0);
              falloff *= falloff;
              float sampleCos = dot(delta / dist, V);
              float hCos = mix(min(lowCos1, sampleCos), sampleCos, falloff);
              c1 = max(c1, hCos);
            }
          }
        }
      }

      vec2 uvPos = texUv + omegaTex * distPx;
      if (uvPos.x >= 0.0 && uvPos.x <= 1.0 && uvPos.y >= 0.0 && uvPos.y <= 1.0) {
        float rawS = texture(depthMap, uvPos).r;
        float linS = linearizeDepth(rawS);
        if (!isBackground(rawS, linS)) {
          vec3 delta = reconstructViewPos(uvPos, linS) - PBiased;
          float dist2 = dot(delta, delta);
          if (dist2 > 1e-6) {
            float dist = sqrt(dist2);
            if (dist < radius) {
              float falloff = clamp((radius - dist) * invFalloffRange, 0.0, 1.0);
              falloff *= falloff;
              float sampleCos = dot(delta / dist, V);
              float hCos = mix(min(lowCos2, sampleCos), sampleCos, falloff);
              c2 = max(c2, hCos);
            }
          }
        }
      }
    }

    float h1 = clamp(-acos(clamp(c1, -1.0, 1.0)), h1Min, min(h2Max, 0.0));
    float h2 = clamp(acos(clamp(c2, -1.0, 1.0)), max(h1Min, 0.0), h2Max);

    float fullArc = integrateArc(h1Min, nAngle, cosN, sinN) +
                    integrateArc(h2Max, nAngle, cosN, sinN);
    float visArc = integrateArc(h1, nAngle, cosN, sinN) +
                   integrateArc(h2, nAngle, cosN, sinN);
    float visSlice = clamp(visArc / max(fullArc, 1e-4), 0.0, 1.0);

    totalVis += projNLen * visSlice;
    totalWeight += projNLen;
  }

  float ao = totalWeight > 1e-4 ? clamp(totalVis / totalWeight, 0.0, 1.0) : 1.0;
  ao = pow(ao, max(gtao.settings.y, 0.01));
  ao = sanitizeUnit(ao);
  fragAo = vec4(ao, ao, ao, 1.0);
}
