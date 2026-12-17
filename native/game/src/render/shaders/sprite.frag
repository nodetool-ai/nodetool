#version 440
layout(location=0) in vec2 uv;
layout(location=1) in vec4 tint;
layout(location=2) in vec3 world;
layout(location=0) out vec4 fragColor;
layout(std140,binding=0) uniform Lights { vec4 ambient; vec4 points[64]; } lights;
layout(binding=1) uniform sampler2D surface;
void main() {
 vec4 sampled = texture(surface, uv);
 vec4 color = vec4(sampled.rgb * tint.rgb * tint.a, sampled.a * tint.a);
 if (world.z < 0.5) {
  vec3 lighting = lights.ambient.rgb;
  int lightCount = int(lights.ambient.a);
  for (int i = 0; i < lightCount; ++i) {
   vec4 p = lights.points[i * 2];
   vec2 delta = world.xy - p.xy;
   float distSq = dot(delta, delta);
   float radiusSq = p.z * p.z;
   if (distSq < radiusSq && p.z > 0.0) {
    vec4 c = lights.points[i * 2 + 1];
    float attenuation = pow(max(0.0, 1.0 - sqrt(distSq) / p.z), p.w);
    lighting += c.rgb * c.a * attenuation;
   }
  }
  color.rgb *= clamp(lighting, 0.0, 1.0);
 }
 fragColor = color;
}
