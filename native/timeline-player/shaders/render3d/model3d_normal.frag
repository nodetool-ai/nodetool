#version 440

layout(location = 0) in vec3 vWorldPos;
layout(location = 1) in vec3 vWorldNormal;
layout(location = 2) in vec3 vViewNormal;
layout(location = 3) in vec4 vWorldTangent;
layout(location = 4) in vec2 vUv;
layout(location = 5) in vec4 vColor;
layout(location = 6) in float vViewDepth;

layout(location = 0) out vec4 fragColor;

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

void main() {
    float len2 = dot(vViewNormal, vViewNormal);
    vec3 n = len2 > 1e-12 ? vViewNormal * inversesqrt(len2) : vec3(0.0, 0.0, 1.0);
    if (flags2.y > 0.5 && !gl_FrontFacing) {
        n = -n;
    }
    fragColor = vec4(n * 0.5 + vec3(0.5), 1.0);
}
