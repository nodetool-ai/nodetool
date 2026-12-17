// Shared std140 parameter block of every PostFX entry point.
// Matches struct Uniforms in PostFX3D.cpp.
layout(std140,binding=0) uniform Params { mat4 clipCorrection; vec4 metrics; vec4 p0; vec4 p1; vec4 p2; };
