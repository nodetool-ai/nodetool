#version 440

layout(location = 0) in vec4 position;
layout(location = 1) in vec2 texCoord;
layout(location = 0) out vec2 vLocalPos;

layout(std140, binding = 0) uniform buf {
    mat4 qt_Matrix;
    vec4 canvasColor;
    vec4 gridColor;
    vec2 originDev;
    float periodDev;
    float halfArmDev;
    float dpr;
    float qt_Opacity;
};

void main() {
    vLocalPos = texCoord;
    gl_Position = qt_Matrix * position;
}
