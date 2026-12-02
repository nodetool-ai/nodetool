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
    vec4 depthParams; // x = nearDepth, y = farDepth, z = isPerspective, w = unused
    vec4 ambientColor;
    vec4 groundColor;
    vec4 lightDir[3];
    vec4 lightColor[3];
};

void main() {
    float nearDepth = depthParams.x;
    float farDepth = max(depthParams.y, nearDepth + 1e-5);
    float normalized = clamp((vViewDepth - nearDepth) / (farDepth - nearDepth), 0.0, 1.0);
    float grey = 1.0 - normalized;
    fragColor = vec4(grey, grey, grey, 1.0);
}
