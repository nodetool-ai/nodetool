#version 440

layout(location = 0) in vec2 uv;
layout(location = 0) out vec4 fragColor;

layout(std140, binding = 0) uniform ProbeUniforms {
    mat4 mvp;
    vec4 params; // x = alphaScale, y = hdrBoost, z = unused, w = unused
};

void main() {
    // Top-left quadrant: fully transparent (a = 0.0) to prove transparent clear + alpha output.
    if (uv.x < 0.25 && uv.y < 0.25) {
        fragColor = vec4(0.0, 0.0, 0.0, 0.0);
        return;
    }

    // Bottom-right quadrant: fully opaque (a = 1.0) with optional HDR boost (> 1.0 on RGBA16F).
    if (uv.x >= 0.75 && uv.y >= 0.75) {
        vec3 straight = vec3(0.25, 0.50, 0.85) * params.y;
        fragColor = vec4(straight, 1.0);
        return;
    }

    // Remainder: smooth premultiplied semi-transparent gradient with a strictly in (0, 1).
    float alpha = clamp((0.125 + 0.75 * (0.5 * uv.x + 0.5 * uv.y)) * params.x, 0.05, 0.95);
    vec3 straight = vec3(uv.x * params.y, uv.y * params.y, 0.5 * (1.0 - uv.x) + 0.002);
    fragColor = vec4(straight * alpha, alpha);
}
