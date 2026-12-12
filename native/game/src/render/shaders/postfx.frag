// Jimenez 13-tap downsample / 3x3 tent upsample bloom pyramid and the final
// color pass: bloom addition, AgX tonemap and vignette. See native/game/assets/SMAA.md and native/game/licenses/three-LICENSE.
#version 440
#extension GL_GOOGLE_include_directive : require
layout(location=0) in vec2 vUv;
layout(location=0) out vec4 outColor;
#include "postfx_uniforms.glsl"
layout(binding=1) uniform sampler2D t0;
layout(binding=2) uniform sampler2D t1;

vec4 sampleRT(sampler2D tex,vec2 uv){
 return texture(tex,vec2(uv.x,metrics.z>0.5?uv.y:1.0-uv.y));
}

// IEEE-754 float bit check avoids fast-math compilers eliminating isnan/isinf.
vec3 sanitizeHdr(vec3 c){
 uvec3 bits=floatBitsToUint(c);
 bvec3 nonFinite=equal(bits&uvec3(0x7f800000u),uvec3(0x7f800000u));
 return clamp(mix(c,vec3(0.0),nonFinite),vec3(0.0),vec3(65504.0));
}

float luminance(vec3 c){
 return dot(c,vec3(0.2126,0.7152,0.0722));
}

vec3 brightExtract(vec3 c){
 vec3 rgb=sanitizeHdr(c);
 float l=luminance(rgb);
 float factor=p2.w>0.0?smoothstep(p1.x,p1.x+p2.w,l):step(p1.x,l);
 return rgb*factor;
}

vec3 downsample13KarisBright(sampler2D tex,vec2 uv,vec2 texel){
 vec3 a=brightExtract(sampleRT(tex,uv+vec2(-2.0, 2.0)*texel).rgb);
 vec3 b=brightExtract(sampleRT(tex,uv+vec2( 0.0, 2.0)*texel).rgb);
 vec3 c=brightExtract(sampleRT(tex,uv+vec2( 2.0, 2.0)*texel).rgb);
 vec3 d=brightExtract(sampleRT(tex,uv+vec2(-2.0, 0.0)*texel).rgb);
 vec3 e=brightExtract(sampleRT(tex,uv).rgb);
 vec3 f=brightExtract(sampleRT(tex,uv+vec2( 2.0, 0.0)*texel).rgb);
 vec3 g=brightExtract(sampleRT(tex,uv+vec2(-2.0,-2.0)*texel).rgb);
 vec3 h=brightExtract(sampleRT(tex,uv+vec2( 0.0,-2.0)*texel).rgb);
 vec3 i=brightExtract(sampleRT(tex,uv+vec2( 2.0,-2.0)*texel).rgb);
 vec3 j=brightExtract(sampleRT(tex,uv+vec2(-1.0, 1.0)*texel).rgb);
 vec3 k=brightExtract(sampleRT(tex,uv+vec2( 1.0, 1.0)*texel).rgb);
 vec3 l=brightExtract(sampleRT(tex,uv+vec2(-1.0,-1.0)*texel).rgb);
 vec3 m=brightExtract(sampleRT(tex,uv+vec2( 1.0,-1.0)*texel).rgb);

 vec3 g0=(j+k+l+m)*0.25;
 vec3 g1=(a+b+d+e)*0.25;
 vec3 g2=(b+c+e+f)*0.25;
 vec3 g3=(d+e+g+h)*0.25;
 vec3 g4=(e+f+h+i)*0.25;

 float w0=0.5/(1.0+luminance(g0));
 float w1=0.125/(1.0+luminance(g1));
 float w2=0.125/(1.0+luminance(g2));
 float w3=0.125/(1.0+luminance(g3));
 float w4=0.125/(1.0+luminance(g4));
 float wSum=max(w0+w1+w2+w3+w4,1e-5);
 return sanitizeHdr((g0*w0+g1*w1+g2*w2+g3*w3+g4*w4)/wSum);
}

vec3 downsample13Box(sampler2D tex,vec2 uv,vec2 texel){
 vec3 a=sampleRT(tex,uv+vec2(-2.0, 2.0)*texel).rgb;
 vec3 b=sampleRT(tex,uv+vec2( 0.0, 2.0)*texel).rgb;
 vec3 c=sampleRT(tex,uv+vec2( 2.0, 2.0)*texel).rgb;
 vec3 d=sampleRT(tex,uv+vec2(-2.0, 0.0)*texel).rgb;
 vec3 e=sampleRT(tex,uv).rgb;
 vec3 f=sampleRT(tex,uv+vec2( 2.0, 0.0)*texel).rgb;
 vec3 g=sampleRT(tex,uv+vec2(-2.0,-2.0)*texel).rgb;
 vec3 h=sampleRT(tex,uv+vec2( 0.0,-2.0)*texel).rgb;
 vec3 i=sampleRT(tex,uv+vec2( 2.0,-2.0)*texel).rgb;
 vec3 j=sampleRT(tex,uv+vec2(-1.0, 1.0)*texel).rgb;
 vec3 k=sampleRT(tex,uv+vec2( 1.0, 1.0)*texel).rgb;
 vec3 l=sampleRT(tex,uv+vec2(-1.0,-1.0)*texel).rgb;
 vec3 m=sampleRT(tex,uv+vec2( 1.0,-1.0)*texel).rgb;

 vec3 down=e*0.125
          +(a+c+g+i)*0.03125
          +(b+d+f+h)*0.0625
          +(j+k+l+m)*0.125;
 return sanitizeHdr(down);
}

vec3 tentUpsample3x3(sampler2D tex,vec2 uv,vec2 texel){
 vec3 s=vec3(0.0);
 s+=sampleRT(tex,uv+vec2(-texel.x, texel.y)).rgb*(1.0/16.0);
 s+=sampleRT(tex,uv+vec2(     0.0, texel.y)).rgb*(2.0/16.0);
 s+=sampleRT(tex,uv+vec2( texel.x, texel.y)).rgb*(1.0/16.0);
 s+=sampleRT(tex,uv+vec2(-texel.x,     0.0)).rgb*(2.0/16.0);
 s+=sampleRT(tex,uv                        ).rgb*(4.0/16.0);
 s+=sampleRT(tex,uv+vec2( texel.x,     0.0)).rgb*(2.0/16.0);
 s+=sampleRT(tex,uv+vec2(-texel.x,-texel.y)).rgb*(1.0/16.0);
 s+=sampleRT(tex,uv+vec2(     0.0,-texel.y)).rgb*(2.0/16.0);
 s+=sampleRT(tex,uv+vec2( texel.x,-texel.y)).rgb*(1.0/16.0);
 return sanitizeHdr(s);
}

vec3 agx(vec3 color){
 const mat3 to2020=mat3(vec3(.6274,.0691,.0164),vec3(.3293,.9195,.0880),vec3(.0433,.0113,.8956));
 const mat3 toSRGB=mat3(vec3(1.6605,-.1246,-.0182),vec3(-.5876,1.1329,-.1006),vec3(-.0728,-.0083,1.1187));
 const mat3 inset=mat3(vec3(.856627153315983,.137318972929847,.11189821299995),vec3(.0951212405381588,.761241990602591,.0767994186031903),vec3(.0482516061458583,.101439036467562,.811302368396859));
 const mat3 outset=mat3(vec3(1.1271005818144368,-.1413297634984383,-.14132976349843826),vec3(-.11060664309660323,1.157823702216272,-.11060664309660294),vec3(-.016493938717834573,-.016493938717834257,1.2519364065950405));
 color=inset*(to2020*(color*p1.y));
 color=clamp((log2(max(color,vec3(1e-10)))+12.47393)/(4.026069+12.47393),0.0,1.0);
 vec3 x2=color*color,x4=x2*x2;
 color=15.5*x4*x2-40.14*x4*color+31.96*x4-6.868*x2*color+.4298*x2+.1191*color-.00232;
 color=outset*color;
 return clamp(toSRGB*pow(max(vec3(0.0),color),vec3(2.2)),0.0,1.0);
}

vec3 srgb(vec3 value){
 return mix(pow(value,vec3(.41666))*1.055-vec3(.055),value*12.92,lessThanEqual(value,vec3(.0031308)));
}

// Matches an RGBA16F color-attachment store (truncate to FP16 precision,
// overflow to Inf, subnormals kept) so the fused final pass stays bit-identical
// to the former separate bloom-add and tonemap passes.
float roundHalf(float x){
 uint bits=floatBitsToUint(x);
 uint sign=bits&0x80000000u;
 uint magnitude=bits&0x7fffffffu;
 if(magnitude>=0x7f800000u){return x;}
 if(magnitude>=0x47800000u){return uintBitsToFloat(sign|0x7f800000u);}
 if(magnitude<0x38800000u){
  float quanta=floor(uintBitsToFloat(magnitude)*16777216.0);
  return uintBitsToFloat(sign|floatBitsToUint(quanta*(1.0/16777216.0)));
 }
 return uintBitsToFloat(sign|(magnitude&0xffffe000u));
}

vec3 roundHalf(vec3 v){
 return vec3(roundHalf(v.x),roundHalf(v.y),roundHalf(v.z));
}

// Operations 0-2 build the bloom pyramid. Operation 3 is the final color pass
// with feature bits added: 1 adds bloom (t1), 2 applies the vignette.
void main(){
 int operation=int(p0.x);
 if(operation==0){
  outColor=vec4(downsample13KarisBright(t0,vUv,p0.zw),1.0);
 }else if(operation==1){
  outColor=vec4(downsample13Box(t0,vUv,p0.zw),1.0);
 }else if(operation==2){
  float filterScale=mix(0.5,1.5,clamp(p1.w,0.0,1.0));
  vec3 upsampled=tentUpsample3x3(t0,vUv,p0.zw*filterScale);
  vec3 current=sanitizeHdr(sampleRT(t1,vUv).rgb);
  outColor=vec4(sanitizeHdr(current+upsampled*p0.y),1.0);
 }else{
  int features=operation-3;
  vec4 base=sampleRT(t0,vUv);
  vec3 hdr=base.rgb;
  if((features&1)!=0){
   float filterScale=mix(0.5,1.5,clamp(p1.w,0.0,1.0));
   vec3 bloom=tentUpsample3x3(t1,vUv,p0.zw*filterScale)*p1.z;
   hdr=roundHalf(sanitizeHdr(base.rgb)+bloom);
  }
  vec3 color=srgb(agx(sanitizeHdr(hdr)));
  if((features&2)!=0){
   color=roundHalf(color);
   float d=length(vUv-vec2(.5))*1.41421356;
   float shade=smoothstep(p2.y,p2.y+p2.z,d);
   color=color*(1.0-p2.x*shade);
  }
  outColor=vec4(color,base.a);
 }
}
