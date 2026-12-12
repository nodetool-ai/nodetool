#version 440
layout(location=0) in vec2 corner;
layout(location=1) in vec4 centerClipWorld;
layout(location=2) in vec4 axisXClipWorld;
layout(location=3) in vec4 axisYClipWorld;
layout(location=4) in vec4 uvRect;
layout(location=5) in vec4 color;
layout(location=6) in float unlit;
layout(location=0) out vec2 uv;
layout(location=1) out vec4 tint;
layout(location=2) out vec3 world;
void main() {
 vec2 clipPos = centerClipWorld.xy + corner.x * axisXClipWorld.xy + corner.y * axisYClipWorld.xy;
 vec2 worldPos = centerClipWorld.zw + corner.x * axisXClipWorld.zw + corner.y * axisYClipWorld.zw;
 vec2 unitUv = vec2(corner.x * 0.5 + 0.5, 0.5 - corner.y * 0.5);
 gl_Position = vec4(clipPos, 0.0, 1.0);
 uv = uvRect.xy + unitUv * uvRect.zw;
 tint = color;
 world = vec3(worldPos, unlit);
}
