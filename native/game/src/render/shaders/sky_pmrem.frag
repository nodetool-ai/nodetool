#version 440
#extension GL_GOOGLE_include_directive : require
// Exact 256-sample GGX VNDF filter from three@0.185.1 PMREMGenerator.js.
// Copyright 2010-2026 three.js authors. MIT: ../Sky3D-LICENSE.txt.
#include "sky_ibl.glsl"
layout(location=0) in vec3 direction;
layout(location=0) out vec4 color;
layout(std140,binding=0) uniform Params{vec4 settings;};
layout(binding=1) uniform sampler2D source;
layout(std140,binding=2) uniform GgxSamples{vec4 samples[256];};
void main(){vec3 N=normalize(direction);float roughness=settings.z;if(roughness<.001){color=vec4(skyBilinearCubeUV(source,N,settings.y),1);return;}
 vec3 up=abs(N.z)<.999?vec3(0,0,1):vec3(1,0,0),tangent=normalize(cross(up,N)),bitangent=cross(N,tangent),sum=vec3(0);float weight=0,alpha=roughness*roughness;
 for(uint i=0u;i<256u;++i){vec3 nh=samples[i].xyz;vec3 hTangent=normalize(vec3(alpha*nh.xy,nh.z));vec3 H=normalize(tangent*hTangent.x+bitangent*hTangent.y+N*hTangent.z),L=normalize(2.0*dot(N,H)*H-N);float cosine=max(dot(N,L),0.0);if(cosine>0.0){sum+=skyBilinearCubeUV(source,L,settings.y)*cosine;weight+=cosine;}}
 color=vec4(weight>0.0?sum/weight:sum,1);
}
