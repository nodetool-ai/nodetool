#version 440

layout(location = 0) in vec3 inPosition;
layout(location = 1) in vec3 inNormal;
layout(location = 2) in vec4 inTangent;
layout(location = 3) in vec2 inUv;
layout(location = 4) in vec4 inColor;
layout(location = 5) in vec4 inJoints;
layout(location = 6) in vec4 inWeights;

layout(location = 0) out vec3 vWorldPos;
layout(location = 1) out vec3 vWorldNormal;
layout(location = 2) out vec3 vViewNormal;
layout(location = 3) out vec4 vWorldTangent;
layout(location = 4) out vec2 vUv;
layout(location = 5) out vec4 vColor;
layout(location = 6) out float vViewDepth;

layout(std140, binding = 0) uniform SceneBuf {
    mat4 viewProj;
    mat4 viewMat;
    vec4 cameraPos;    // xyz = eye world pos, w = yUpSign (+1 Y-up FB, -1 Y-down FB)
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
    vec4 pbrFactors;
    vec4 emissiveFactor;
    vec4 flags0; // x = alphaMode, y = unlit, z = hasTangents, w = hasSkinning
    vec4 flags1; // x = hasBaseColorTex, y = hasMetRoughTex, z = hasNormalTex, w = hasOcclusionTex
    vec4 flags2; // x = hasEmissiveTex, y = doubleSided, z = hasVertexColors, w = unused
    vec4 uvRow0[5];
    vec4 uvRow1[5];
};

layout(std140, binding = 2) uniform SkinBuf {
    mat4 jointMatrices[128];
};

vec3 safeNormalize(vec3 v, vec3 fallback) {
    float len2 = dot(v, v);
    return len2 > 1e-12 ? v * inversesqrt(len2) : fallback;
}

void main() {
    vec3 worldPos;
    vec3 worldNormal;
    vec3 worldTangent;

    if (flags0.w > 0.5) {
        // Skin joint matrices are already in world space (world[joint] * inverseBind[j]).
        ivec4 j = clamp(ivec4(inJoints + vec4(0.5)), ivec4(0), ivec4(127));
        vec4 w = inWeights;
        float wSum = w.x + w.y + w.z + w.w;
        mat4 skinMat = wSum > 1e-6
            ? (w.x * jointMatrices[j.x]
               + w.y * jointMatrices[j.y]
               + w.z * jointMatrices[j.z]
               + w.w * jointMatrices[j.w])
            : mat4(1.0);
        worldPos = (skinMat * vec4(inPosition, 1.0)).xyz;
        mat3 skin3 = mat3(skinMat);
        worldNormal = safeNormalize(skin3 * inNormal, vec3(0.0, 0.0, 1.0));
        worldTangent = safeNormalize(skin3 * inTangent.xyz, vec3(1.0, 0.0, 0.0));
    } else {
        worldPos = (modelMat * vec4(inPosition, 1.0)).xyz;
        worldNormal = safeNormalize(mat3(normalMat) * inNormal, vec3(0.0, 0.0, 1.0));
        worldTangent = safeNormalize(mat3(modelMat) * inTangent.xyz, vec3(1.0, 0.0, 0.0));
    }

    vec4 viewPos = viewMat * vec4(worldPos, 1.0);
    vWorldPos = worldPos;
    vWorldNormal = worldNormal;
    vViewNormal = safeNormalize(mat3(viewMat) * worldNormal, vec3(0.0, 0.0, 1.0));
    vWorldTangent = vec4(worldTangent, inTangent.w);
    vUv = inUv;
    vColor = inColor;
    vViewDepth = -viewPos.z;
    gl_Position = viewProj * vec4(worldPos, 1.0);
}
