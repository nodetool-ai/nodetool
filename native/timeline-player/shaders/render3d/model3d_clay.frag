#version 440

layout(location = 0) in vec3 vWorldPos;
layout(location = 1) in vec3 vWorldNormal;
layout(location = 2) in vec3 vViewNormal;
layout(location = 3) in vec4 vWorldTangent;
layout(location = 4) in vec2 vUv;
layout(location = 5) in vec4 vColor;
layout(location = 6) in float vViewDepth;

layout(location = 0) out vec4 fragColor;

layout(std140, binding = 0) uniform SceneBuf {
    mat4 viewProj;
    mat4 viewMat;
    vec4 cameraPos;
    vec4 depthParams;
    vec4 ambientColor;
    vec4 groundColor;
    vec4 lightDir[3];
    vec4 lightColor[3];
};

layout(std140, binding = 1) uniform DrawBuf {
    mat4 modelMat;
    mat4 normalMat;
    vec4 baseColorFactor;
    vec4 pbrFactors;
    vec4 emissiveFactor;
    vec4 flags0;
    vec4 flags1;
    vec4 flags2;
    vec4 uvRow0[5];
    vec4 uvRow1[5];
};

const float RECIPROCAL_PI = 0.3183098861837907;
const float EPSILON = 1e-6;
// MODEL3D_CLAY_COLOR = 0x8c8c8c sRGB (140/255 = 0.5490196) converted to linear.
const vec3 CLAY_LINEAR = vec3(0.26225066, 0.26225066, 0.26225066);
const float CLAY_ROUGHNESS = 0.9;

vec3 safeNormalize(vec3 v, vec3 fallback) {
    float len2 = dot(v, v);
    return len2 > 1e-12 ? v * inversesqrt(len2) : fallback;
}

vec3 linearToSrgb(vec3 c) {
    vec3 clamped = max(c, vec3(0.0));
    vec3 lo = clamped * 12.92;
    vec3 hi = 1.055 * pow(clamped, vec3(1.0 / 2.4)) - vec3(0.055);
    return clamp(mix(hi, lo, lessThanEqual(clamped, vec3(0.0031308))), vec3(0.0), vec3(1.0));
}

vec3 neutralToneMapping(vec3 color) {
    const float StartCompression = 0.8 - 0.04;
    const float Desaturation = 0.15;
    float x = min(color.r, min(color.g, color.b));
    float offset = x < 0.08 ? x - 6.25 * x * x : 0.04;
    color -= offset;
    float peak = max(color.r, max(color.g, color.b));
    if (peak < StartCompression) {
        return color;
    }
    float d = 1.0 - StartCompression;
    float newPeak = 1.0 - d * d / (peak + d - StartCompression);
    color *= newPeak / peak;
    float g = 1.0 - 1.0 / (Desaturation * (peak - newPeak) + 1.0);
    return mix(color, vec3(newPeak), g);
}

float D_GGX(float alpha, float dotNH) {
    float a2 = alpha * alpha;
    float denom = dotNH * dotNH * (a2 - 1.0) + 1.0;
    return RECIPROCAL_PI * a2 / max(denom * denom, EPSILON);
}

float V_GGX_SmithCorrelated(float alpha, float dotNL, float dotNV) {
    float a2 = alpha * alpha;
    float gv = dotNL * sqrt(a2 + (1.0 - a2) * dotNV * dotNV);
    float gl = dotNV * sqrt(a2 + (1.0 - a2) * dotNL * dotNL);
    return 0.5 / max(gv + gl, EPSILON);
}

void main() {
    vec3 N = safeNormalize(vWorldNormal, vec3(0.0, 0.0, 1.0));
    if (flags2.y > 0.5 && !gl_FrontFacing) {
        N = -N;
    }

    vec3 V = safeNormalize(cameraPos.xyz - vWorldPos, vec3(0.0, 0.0, 1.0));
    float dotNV = max(dot(N, V), 1e-4);
    vec3 F0 = vec3(0.04);

    vec3 indirectIrradiance = ambientColor.w > 0.5
        ? mix(groundColor.rgb, ambientColor.rgb, 0.5 * N.y + 0.5)
        : ambientColor.rgb;
    vec3 colorLinear = indirectIrradiance * (CLAY_LINEAR * RECIPROCAL_PI);

    int lightCount = int(groundColor.w + 0.5);
    float alphaRough = CLAY_ROUGHNESS * CLAY_ROUGHNESS;
    for (int i = 0; i < 3; ++i) {
        if (i >= lightCount) {
            break;
        }
        vec3 L = lightDir[i].xyz;
        float dotNL = max(dot(N, L), 0.0);
        if (dotNL > 0.0) {
            vec3 H = safeNormalize(L + V, N);
            float dotNH = max(dot(N, H), 0.0);
            float dotVH = max(dot(V, H), 0.0);
            float oneMinusVH = 1.0 - dotVH;
            float f5 = oneMinusVH * oneMinusVH * oneMinusVH * oneMinusVH * oneMinusVH;
            vec3 F = F0 + (vec3(1.0) - F0) * f5;
            float D = D_GGX(alphaRough, dotNH);
            float Vis = V_GGX_SmithCorrelated(alphaRough, dotNL, dotNV);
            vec3 irradiance = dotNL * lightColor[i].rgb;
            colorLinear += irradiance * (CLAY_LINEAR * RECIPROCAL_PI + F * (D * Vis));
        }
    }

    vec3 mapped = neutralToneMapping(max(colorLinear, vec3(0.0)));
    vec3 srgb = linearToSrgb(mapped);
    fragColor = vec4(srgb, 1.0);
}
