/**
 * Shared WebGPU compositing shaders.
 *
 * These power the single layer-compositing engine used by both the sketch
 * editor and the timeline preview. The pipeline is:
 *
 *   background → (per layer: blend pass into ping-pong) → blit to target
 *
 * Each layer renders a full-screen quad; the fragment shader maps the
 * screen UV back into the layer texture via a 2×3 inverse-affine matrix,
 * samples the layer (nearest or linear), optionally applies a rounded-rect
 * mask, and composites it over the current accumulation using the W3C
 * compositing formula and the shared blend functions.
 *
 * The `nearest` + `radius == 0` path is identical to the sketch editor's
 * historical blend-composite shader, so migrating sketch onto this engine
 * does not change its output. `linear` sampling and the rounded-rect mask
 * are opt-in via uniforms (used by the timeline for scaled video clips).
 */

import { WGSL_BLEND_FUNCTIONS } from "../blend/wgsl.js";

// ─── Full-screen quad vertex shader (4-vertex triangle strip) ─────────────

export const FULLSCREEN_QUAD_VERTEX = /* wgsl */ `
struct VertexOutput {
  @builtin(position) position: vec4f,
  @location(0) uv: vec2f,
};

@vertex
fn vs_main(@builtin(vertex_index) vertexIndex: u32) -> VertexOutput {
  var pos = array<vec2f, 4>(
    vec2f(-1.0, -1.0),
    vec2f( 1.0, -1.0),
    vec2f(-1.0,  1.0),
    vec2f( 1.0,  1.0),
  );
  var uv = array<vec2f, 4>(
    vec2f(0.0, 1.0),
    vec2f(1.0, 1.0),
    vec2f(0.0, 0.0),
    vec2f(1.0, 0.0),
  );
  var out: VertexOutput;
  out.position = vec4f(pos[vertexIndex], 0.0, 1.0);
  out.uv = uv[vertexIndex];
  return out;
}
`;

// ─── Blend composite fragment shader ──────────────────────────────────────
//
// Uniform layout (4 × vec4f = 64 bytes):
//   params0: opacity, blendMode (as f32), canvasW, canvasH
//   invRow0: a, b, tx, _   (inverse affine row 0: screen px → layer texel)
//   invRow1: c, d, ty, _   (inverse affine row 1)
//   invRow2: p, q, r, _    (projective denominator)
//   params1: borderRadius (normalized 0..0.5), smoothness, filterMode, _
//     filterMode: 0 = nearest (textureLoad), 1 = linear (sampler)
//   params2: wipeEdge, wipeProgress, wipeSoftness, _
//     wipeEdge: 0 = no mask, 1 = left, 2 = right, 3 = top, 4 = bottom
//     (edge the reveal starts from, in the layer's own quad space)

export const BLEND_COMPOSITE_FRAGMENT = /* wgsl */ `
struct BlendUniforms {
  params0: vec4f,
  invRow0: vec4f,
  invRow1: vec4f,
  invRow2: vec4f,
  params1: vec4f,
  params2: vec4f,
};

@group(0) @binding(0) var<uniform> u: BlendUniforms;
@group(0) @binding(1) var srcTexture: texture_2d<f32>;
@group(0) @binding(2) var dstTexture: texture_2d<f32>;
@group(0) @binding(3) var srcSampler: sampler;

${WGSL_BLEND_FUNCTIONS}

fn sdRoundedRect(p: vec2f, b: vec2f, r: f32) -> f32 {
  let q = abs(p) - b + vec2f(r);
  return min(max(q.x, q.y), 0.0) + length(max(q, vec2f(0.0))) - r;
}

@fragment
fn fs_blend(@location(0) uv: vec2f) -> @location(0) vec4f {
  let opacity = u.params0.x;
  let blendMode = u32(u.params0.y);
  let canvasSize = u.params0.zw;
  let radius = u.params1.x;
  let smoothness = u.params1.y;
  let filterMode = u32(u.params1.z);

  // Destination = current accumulation, sampled at the screen UV (1:1).
  let dstDims = textureDimensions(dstTexture);
  let dstPx = vec2i(
    i32(clamp(floor(uv.x * f32(dstDims.x)), 0.0, f32(dstDims.x) - 1.0)),
    i32(clamp(floor(uv.y * f32(dstDims.y)), 0.0, f32(dstDims.y) - 1.0))
  );
  let dst = textureLoad(dstTexture, dstPx, 0);

  // Map screen UV → layer texel through the inverse homography.
  let px = uv * canvasSize;
  let denominator = dot(u.invRow2.xyz, vec3f(px, 1.0));
  if (abs(denominator) < 0.000001) { return dst; }
  let texel = vec2f(
    u.invRow0.x * px.x + u.invRow0.y * px.y + u.invRow0.z,
    u.invRow1.x * px.x + u.invRow1.y * px.y + u.invRow1.z
  ) / denominator;
  let dims = textureDimensions(srcTexture);
  let dimsF = vec2f(f32(dims.x), f32(dims.y));

  if (texel.x < 0.0 || texel.x >= dimsF.x || texel.y < 0.0 || texel.y >= dimsF.y) {
    return dst;
  }

  var srcRaw: vec4f;
  if (filterMode == 1u) {
    srcRaw = textureSampleLevel(srcTexture, srcSampler, texel / dimsF, 0.0);
  } else {
    let ix = i32(clamp(floor(texel.x), 0.0, max(dimsF.x - 1.0, 0.0)));
    let iy = i32(clamp(floor(texel.y), 0.0, max(dimsF.y - 1.0, 0.0)));
    srcRaw = textureLoad(srcTexture, vec2i(ix, iy), 0);
  }

  var sa = srcRaw.a * opacity;

  // Optional rounded-rect mask in layer-local [-1, 1] space.
  if (radius > 0.0) {
    let local = (texel / dimsF) * 2.0 - vec2f(1.0);
    let aspect = select(dimsF.x / dimsF.y, 1.0, dimsF.y == 0.0);
    var p = local;
    if (aspect > 1.0) {
      p.y = p.y / aspect;
    } else {
      p.x = p.x * aspect;
    }
    let halfSize = vec2f(min(1.0, aspect), min(1.0, 1.0 / aspect));
    let r = clamp(radius, 0.0, 0.5) * 2.0 * min(halfSize.x, halfSize.y);
    let dist = sdRoundedRect(p, halfSize, r);
    let mask = 1.0 - smoothstep(-smoothness, smoothness, dist);
    sa = sa * mask;
  }

  // Optional directional wipe mask in the layer's normalized quad space
  // (texel / dims), so the wipe edge rotates with the layer. c measures
  // distance from the named edge; the reveal front sits at
  // e = progress * (1 + softness), which clears the whole layer (including the
  // feather band) exactly at progress 1 and hides it all at progress 0.
  let wipeEdge = u32(u.params2.x);
  if (wipeEdge != 0u) {
    let progress = u.params2.y;
    // A tiny floor keeps smoothstep well-defined; softness 0 stays visually a
    // hard (sub-texel) edge.
    let softness = max(u.params2.z, 1e-4);
    let n = texel / dimsF;
    var c = n.x; // 1u: reveal from the left edge
    if (wipeEdge == 2u) {
      c = 1.0 - n.x; // from the right edge
    } else if (wipeEdge == 3u) {
      c = n.y; // from the top edge (texel row 0)
    } else if (wipeEdge == 4u) {
      c = 1.0 - n.y; // from the bottom edge
    }
    let e = progress * (1.0 + softness);
    sa = sa * (1.0 - smoothstep(e - softness, e, c));
  }

  // Radial iris reveal, in the layer's own normalized space.
  let irisProgress = u.params2.w;
  if (irisProgress >= 0.0) {
    let p = (texel / dimsF - vec2f(0.5)) * 2.0;
    let radial = length(p);
    let feather = max(u.params1.w, 0.0001);
    let edge = irisProgress * (1.41421356 + feather);
    let iris = 1.0 - smoothstep(edge - feather, edge, radial);
    sa = sa * select(iris, 0.0, irisProgress <= 0.0);
  }

  if (sa <= 0.0) {
    return dst;
  }

  let da = dst.a;
  let sc = srcRaw.rgb;
  // Canvas lighter adds premultiplied channels and alpha. Applying a
  // saturated straight-color sum inside source-over loses translucent light.
  if (blendMode == 12u) {
    return min(vec4f(sc * sa + dst.rgb, sa + da), vec4f(1.0));
  }
  // The accumulator stores premultiplied color (ad*Cd); the W3C formula needs
  // straight Cd, so divide RGB by alpha before calling the blend functions.
  // Non-normal modes (multiply, overlay, ...) silently produced wrong values
  // before this un-premultiply was added.
  let dc = select(vec3f(0.0), dst.rgb / max(da, 1.0 / 65535.0), da > 0.0);
  let blended = applyBlendMode(sc, dc, blendMode);

  // W3C compositing in premul-output form:
  //   Co_premul = as*(1 - ad)*Cs + as*ad*B(Cs, Cd) + (1 - as)*ad*Cd
  // The third term (1 - as)*ad*Cd_straight equals (1 - as)*dst.rgb because
  // dst.rgb is already premultiplied (ad*Cd).
  let co = sa * (1.0 - da) * sc + sa * da * blended + (1.0 - sa) * dst.rgb;
  let ao = sa + da * (1.0 - sa);
  return vec4f(co, ao);
}
`;

// ─── Blit fragment shader (composite → target/swap chain) ─────────────────

export const BLIT_FRAGMENT = /* wgsl */ `
@group(0) @binding(0) var blitTexture: texture_2d<f32>;

@fragment
fn fs_blit(@location(0) uv: vec2f) -> @location(0) vec4f {
  let dims = textureDimensions(blitTexture);
  let px = vec2i(
    i32(clamp(floor(uv.x * f32(dims.x)), 0.0, f32(dims.x) - 1.0)),
    i32(clamp(floor(uv.y * f32(dims.y)), 0.0, f32(dims.y) - 1.0))
  );
  return textureLoad(blitTexture, px, 0);
}
`;

// ─── Un-premultiply resolve fragment (premultiplied → straight alpha) ──────
//
// The blend pipeline accumulates premultiplied color. Headless readback wants
// straight (non-premultiplied) RGBA for a faithful PNG encode, so this pass
// divides RGB by alpha on the GPU — replacing a per-pixel CPU loop over the
// whole readback. Pairs with `FULLSCREEN_QUAD_VERTEX` (`vs_main`).

function alphaResolveFragment(encode: string, withPosition = false): string {
  const position = withPosition ? ", @builtin(position) position: vec4f" : "";
  return /* wgsl */ `
@group(0) @binding(0) var srcTexture: texture_2d<f32>;

@fragment
fn fs_unpremultiply(@location(0) uv: vec2f${position}) -> @location(0) vec4f {
  let dims = textureDimensions(srcTexture);
  let px = vec2i(
    i32(clamp(floor(uv.x * f32(dims.x)), 0.0, f32(dims.x) - 1.0)),
    i32(clamp(floor(uv.y * f32(dims.y)), 0.0, f32(dims.y) - 1.0))
  );
  let c = textureLoad(srcTexture, px, 0);
  if (c.a <= 0.0) {
    return vec4f(0.0, 0.0, 0.0, 0.0);
  }
${encode}
}
`;
}

// An RGBA8 input has exact byte values. A floating-point reciprocal can turn
// 1 / 2 * 255 into 127.49999 on Metal. Round the integer ratio half up so
// the result matches a CPU resolve before lossy encoding.
export const UNPREMULTIPLY_RGBA8_FRAGMENT = alphaResolveFragment(/* wgsl */ `
  if (c.a == 1.0) {
    return c;
  }
  let bytes = vec4u(round(c * 255.0));
  let rgb = (bytes.rgb * 255u + vec3u(bytes.a / 2u)) / bytes.a;
  return vec4f(vec3f(rgb) / 255.0, c.a);`);

// Resolve a floating-point precomposite without quantizing its children.
export const UNPREMULTIPLY_FLOAT_FRAGMENT = alphaResolveFragment(/* wgsl */ `
  return vec4f(c.rgb / c.a, c.a);`);

// Keep the shared float-to-byte resolve for fractional samples and for older
// timeline callers that derive their other shaders from this source.
export const UNPREMULTIPLY_FRAGMENT = alphaResolveFragment(/* wgsl */ `
  let straight = vec4f(c.rgb / c.a, c.a);
  return floor(straight * 255.0 + vec4f(0.5)) / 255.0;`);

// An RGBA16F blur accumulator may contain fractional bytes. Compare against
// the midpoint before division, where both products are exact in f32.
export const UNPREMULTIPLY_BLUR_FRAGMENT = alphaResolveFragment(/* wgsl */ `
  let color = clamp(c.rgb, vec3f(0.0), vec3f(c.a));
  let lower = floor(color / c.a * 255.0);
  let rounded = lower + step((lower + vec3f(0.5)) * c.a, color * 255.0);
  return vec4f(rounded, floor(c.a * 255.0 + 0.5)) / 255.0;`);

// Match native DeliveryFrame's centered tile after scene resampling.
export const DITHERED_DELIVERY_FRAGMENT = alphaResolveFragment(/* wgsl */ `
  var rank = 0u;
  for (var bit = 0u; bit < 3u; bit++) {
    let a = (u32(position.x) >> bit) & 1u;
    let b = (u32(position.y) >> bit) & 1u;
    rank |= ((a ^ b) * 2u + b) << (4u - bit * 2u);
  }
  let noise = (f32(rank) + 0.5) / 64.0 - 0.5;
  let rgb = clamp(c.rgb / c.a, vec3f(0.0), vec3f(1.0));
  return vec4f(floor(rgb * 255.0 + noise + 0.5) / 255.0, c.a);`, true);
