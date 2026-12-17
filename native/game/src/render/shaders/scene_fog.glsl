#ifndef NODETOOL_SCENE_FOG
#define NODETOOL_SCENE_FOG
// Exponential height fog shared by forward PBR and soft particles.
// settings: density, base height, height falloff, maximum opacity.
vec3 applyHeightFog(vec3 color,vec3 position,vec3 camera,vec3 fogTint,vec4 settings) {
 float distance=length(position-camera),delta=settings.z*abs(position.y-camera.y);
 float average=delta<.001?1.0-delta*.5+delta*delta/6.0:(1.0-exp(-min(60.0,delta)))/delta;
 float exponent=clamp(-settings.z*(min(position.y,camera.y)-settings.y),-60.0,60.0);
 float opacity=min(settings.w,1.0-exp(-min(80.0,settings.x*distance*exp(exponent)*average)));
 return mix(color,fogTint,opacity);
}
#endif
