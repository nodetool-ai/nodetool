#ifndef NODETOOL_COFACTOR_NORMAL
#define NODETOOL_COFACTOR_NORMAL
// Transforms a normal by the cofactor of the 3x3 matrix with columns c0..c2.
// The cofactor matches the inverse-transpose direction under non-uniform scale
// and reflection without a matrix inversion. When the cofactor result
// degenerates, the matrix itself transforms the normal. When that degenerates
// too, the caller's fallback is returned.
vec3 cofactorNormal(vec3 c0, vec3 c1, vec3 c2, vec3 normal, vec3 fallback) {
  vec3 cof0 = cross(c1, c2);
  vec3 cof1 = cross(c2, c0);
  vec3 cof2 = cross(c0, c1);
  float det = dot(c0, cof0);
  vec3 n = mat3(cof0, cof1, cof2) * normal;
  if (det < 0.0) {
    n = -n;
  }
  float nLenSq = dot(n, n);
  if (nLenSq > 1e-20) {
    return n * inversesqrt(nLenSq);
  }
  vec3 fallbackN = mat3(c0, c1, c2) * normal;
  float fLenSq = dot(fallbackN, fallbackN);
  return fLenSq > 1e-20 ? fallbackN * inversesqrt(fLenSq) : fallback;
}
#endif
