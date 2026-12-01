#version 440
layout(location = 0) in vec3 position;
layout(location = 1) in vec4 color;
layout(location = 0) out vec4 vColor;
layout(std140, binding = 0) uniform OverlayCamera {
    mat4 viewProjection;
};
void main() {
    vColor = color;
    gl_Position = viewProjection * vec4(position, 1.0);
}
