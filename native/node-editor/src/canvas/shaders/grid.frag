#version 440

// Procedural scene-locked cross grid matching CanvasStyle.cpp paintGrid().
// Evaluates exact floating-point period and double-wrapped phase per fragment
// so zooming never drifts, shears, or jumps across integer texture periods.

layout(location = 0) in vec2 vLocalPos;
layout(location = 0) out vec4 fragColor;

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
    // Device pixel coordinates inside GridItem (pixel (px, py) has center (px + 0.5, py + 0.5)).
    vec2 p = vLocalPos * dpr;
    vec2 pix = floor(p);
    // Exact distance in device pixels from the double-wrapped scene grid origin.
    vec2 d = originDev + p;
    vec2 idx = floor(d / periodDev + 0.5);
    vec2 center = idx * periodDev - originDev;
    // Match QRasterPaintEngine aliased cosmetic line rasterization:
    // coordinate [ix, ix+1) maps to pixel ix via floor().
    vec2 centerPix = floor(center);
    vec2 lo = floor(center - halfArmDev);
    vec2 hi = floor(center + halfArmDev);
    bool horiz = (pix.y == centerPix.y) && (pix.x >= lo.x && pix.x <= hi.x);
    bool vert  = (pix.x == centerPix.x) && (pix.y >= lo.y && pix.y <= hi.y);
    vec3 rgb = (horiz || vert)
        ? mix(canvasColor.rgb, gridColor.rgb, gridColor.a)
        : canvasColor.rgb;
    fragColor = vec4(rgb, 1.0) * qt_Opacity;
}
