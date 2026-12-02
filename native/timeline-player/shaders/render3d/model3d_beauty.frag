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
    vec4 cameraPos;    // xyz = eye world pos, w = yUpSign
    vec4 depthParams;  // x = nearDepth, y = farDepth, z = isPerspective, w = unused
    vec4 ambientColor; // rgb = ambient or hemi sky (linear * intensity), w = isHemisphere
    vec4 groundColor;  // rgb = hemi ground (linear * intensity), w = dirLightCount
    vec4 lightDir[3];
    vec4 lightColor[3];
};

layout(std140, binding = 1) uniform DrawBuf {
    mat4 modelMat;
    mat4 normalMat;
    vec4 baseColorFactor;
    vec4 pbrFactors;     // x = metallic, y = roughness, z = normalScale, w = occlusionStrength
    vec4 emissiveFactor; // rgb = linear emissive * strength, w = alphaCutoff
    vec4 flags0; // x = alphaMode, y = unlit, z = hasTangents, w = hasSkinning
    vec4 flags1; // x = hasBaseColorTex, y = hasMetRoughTex, z = hasNormalTex, w = hasOcclusionTex
    vec4 flags2; // x = hasEmissiveTex, y = doubleSided, z = hasVertexColors, w = unused
    vec4 uvRow0[5];
    vec4 uvRow1[5];
};

layout(binding = 3) uniform sampler2D baseColorMap;
layout(binding = 4) uniform sampler2D metallicRoughnessMap;
layout(binding = 5) uniform sampler2D normalMap;
layout(binding = 6) uniform sampler2D occlusionMap;
layout(binding = 7) uniform sampler2D emissiveMap;

const float RECIPROCAL_PI = 0.3183098861837907;
const float EPSILON = 1e-6;

vec3 safeNormalize(vec3 v, vec3 fallback) {
    float len2 = dot(v, v);
    return len2 > 1e-12 ? v * inversesqrt(len2) : fallback;
}

vec2 transformUv(vec2 uv, int slot) {
    vec4 r0 = uvRow0[slot];
    vec4 r1 = uvRow1[slot];
    return vec2(r0.x * uv.x + r0.y * uv.y + r0.z, r1.x * uv.x + r1.y * uv.y + r1.z);
}

vec3 srgbToLinear(vec3 c) {
    vec3 lo = c / 12.92;
    vec3 hi = pow((c + vec3(0.055)) / 1.055, vec3(2.4));
    return mix(hi, lo, lessThanEqual(c, vec3(0.04045)));
}

vec3 linearToSrgb(vec3 c) {
    vec3 clamped = max(c, vec3(0.0));
    vec3 lo = clamped * 12.92;
    vec3 hi = 1.055 * pow(clamped, vec3(1.0 / 2.4)) - vec3(0.055);
    return clamp(mix(hi, lo, lessThanEqual(clamped, vec3(0.0031308))), vec3(0.0), vec3(1.0));
}

// Khronos PBR Neutral tone mapping (matches Three.js NeutralToneMapping).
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
    vec4 baseTex = vec4(1.0);
    if (flags1.x > 0.5) {
        baseTex = texture(baseColorMap, transformUv(vUv, 0));
        baseTex.rgb = srgbToLinear(baseTex.rgb);
    }
    vec4 baseColor = baseColorFactor * baseTex;
    if (flags2.z > 0.5) {
        baseColor *= vColor;
    }

    int alphaMode = int(flags0.x + 0.5);
    float alpha = 1.0;
    if (alphaMode == 1) {
        if (baseColor.a < emissiveFactor.w) {
            discard;
        }
        alpha = 1.0;
    } else if (alphaMode == 2) {
        alpha = clamp(baseColor.a, 0.0, 1.0);
    }

    vec3 colorLinear;
    if (flags0.y > 0.5) {
        // KHR_materials_unlit: bypass lighting.
        colorLinear = baseColor.rgb;
    } else {
        float faceSign = gl_FrontFacing ? 1.0 : -1.0;
        vec3 N = safeNormalize(vWorldNormal, vec3(0.0, 0.0, 1.0));
        if (flags2.y > 0.5) {
            N *= faceSign;
        }

        if (flags1.z > 0.5) {
            vec2 normalUv = transformUv(vUv, 2);
            vec3 mapN = texture(normalMap, normalUv).xyz * 2.0 - vec3(1.0);
            if (flags0.z > 0.5) {
                vec3 T = safeNormalize(vWorldTangent.xyz - N * dot(vWorldTangent.xyz, N), vec3(1.0, 0.0, 0.0));
                vec3 B = cross(N, T) * vWorldTangent.w;
                if (flags2.y > 0.5) {
                    T *= faceSign;
                    B *= faceSign;
                }
                mapN.xy *= pbrFactors.z;
                N = safeNormalize(T * mapN.x + B * mapN.y + N * mapN.z, N);
            } else {
                // Derivative tangent frame matching Three.js GLTFLoader normalScale.y convention.
                vec3 q0 = dFdx(vWorldPos);
                vec3 q1 = dFdy(vWorldPos) * cameraPos.w;
                vec2 st0 = dFdx(normalUv);
                vec2 st1 = dFdy(normalUv) * cameraPos.w;
                vec3 q1perp = cross(q1, N);
                vec3 q0perp = cross(N, q0);
                vec3 T = q1perp * st0.x + q0perp * st1.x;
                vec3 B = q1perp * st0.y + q0perp * st1.y;
                float det = max(dot(T, T), dot(B, B));
                if (det > 1e-12) {
                    float invScale = inversesqrt(det);
                    mapN.xy *= vec2(pbrFactors.z, -pbrFactors.z);
                    N = safeNormalize((T * invScale) * mapN.x + (B * invScale) * mapN.y + N * mapN.z, N);
                }
            }
        }

        float metallic = clamp(pbrFactors.x, 0.0, 1.0);
        float roughness = clamp(pbrFactors.y, 0.0, 1.0);
        if (flags1.y > 0.5) {
            vec4 mr = texture(metallicRoughnessMap, transformUv(vUv, 1));
            roughness *= mr.g;
            metallic *= mr.b;
        }
        roughness = clamp(roughness, 0.0525, 1.0);

        float ao = 1.0;
        if (flags1.w > 0.5) {
            float occSample = texture(occlusionMap, transformUv(vUv, 3)).r;
            ao = 1.0 + pbrFactors.w * (occSample - 1.0);
        }

        vec3 emissive = emissiveFactor.rgb;
        if (flags2.x > 0.5) {
            emissive *= srgbToLinear(texture(emissiveMap, transformUv(vUv, 4)).rgb);
        }

        vec3 diffuseColor = baseColor.rgb * (1.0 - metallic);
        vec3 F0 = mix(vec3(0.04), baseColor.rgb, metallic);
        vec3 V = safeNormalize(cameraPos.xyz - vWorldPos, vec3(0.0, 0.0, 1.0));
        float dotNV = max(dot(N, V), 1e-4);

        vec3 indirectIrradiance = ambientColor.w > 0.5
            ? mix(groundColor.rgb, ambientColor.rgb, 0.5 * N.y + 0.5)
            : ambientColor.rgb;
        colorLinear = indirectIrradiance * (diffuseColor * RECIPROCAL_PI) * ao;

        int lightCount = int(groundColor.w + 0.5);
        float alphaRough = roughness * roughness;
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
                colorLinear += irradiance * (diffuseColor * RECIPROCAL_PI + F * (D * Vis));
            }
        }
        colorLinear += emissive;
    }

    vec3 mapped = neutralToneMapping(max(colorLinear, vec3(0.0)));
    vec3 srgb = linearToSrgb(mapped);
    fragColor = vec4(srgb * alpha, alpha);
}
