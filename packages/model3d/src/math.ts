/**
 * Transform and color conversions between glTF's storage form and the numbers
 * the editor's Properties panel shows.
 *
 * glTF stores rotation as a quaternion and base color as a linear-space
 * factor; the editor reads Euler degrees in three.js's default XYZ order and a
 * CSS sRGB hex string. Both directions live here so the headless operations and
 * the browser editor cannot disagree about what "45 degrees" or "#ff8800" mean.
 */

export type Vec3 = [number, number, number];
export type Quat = [number, number, number, number];

const DEG = 180 / Math.PI;
const RAD = Math.PI / 180;

const clamp = (value: number, min: number, max: number): number =>
  Math.min(max, Math.max(min, value));

/**
 * Quaternion `[x, y, z, w]` to Euler degrees in XYZ order. The quaternion is
 * normalized first: glTF requires unit rotations, but files from other tools
 * do not always have them, and the extraction below is only valid for one.
 */
export function quaternionToEulerDegrees(q: Quat): Vec3 {
  const length = Math.hypot(q[0], q[1], q[2], q[3]);
  const n = length > 0 && Number.isFinite(length) ? length : 1;
  const [x, y, z, w] = [q[0] / n, q[1] / n, q[2] / n, length > 0 ? q[3] / n : 1];
  // Rotation-matrix elements needed for the XYZ extraction.
  const m11 = 1 - 2 * (y * y + z * z);
  const m12 = 2 * (x * y - z * w);
  const m13 = 2 * (x * z + y * w);
  const m23 = 2 * (y * z - x * w);
  const m33 = 1 - 2 * (x * x + y * y);
  const m22 = 1 - 2 * (x * x + z * z);
  const m32 = 2 * (y * z + x * w);

  const ey = Math.asin(clamp(m13, -1, 1));
  let ex: number;
  let ez: number;
  if (Math.abs(m13) < 0.9999999) {
    ex = Math.atan2(-m23, m33);
    ez = Math.atan2(-m12, m11);
  } else {
    // At |m13| = 1 the X and Z rotations are one degree of freedom, so ez is
    // pinned to 0 and ex carries the combination — which depends on the sign of
    // m13. Only m32 tracks both poles: it is sin(ex + ez) at m13 = +1 and
    // sin(ex - ez) at m13 = -1. m21 agrees at +1 and flips the sign at -1.
    ex = Math.atan2(m32, m22);
    ez = 0;
  }
  return [ex * DEG, ey * DEG, ez * DEG];
}

/** Euler degrees in XYZ order to a quaternion `[x, y, z, w]`. */
export function eulerDegreesToQuaternion(euler: Vec3): Quat {
  const [rx, ry, rz] = euler.map((value) => value * RAD * 0.5) as Vec3;
  const c1 = Math.cos(rx);
  const c2 = Math.cos(ry);
  const c3 = Math.cos(rz);
  const s1 = Math.sin(rx);
  const s2 = Math.sin(ry);
  const s3 = Math.sin(rz);
  return [
    s1 * c2 * c3 + c1 * s2 * s3,
    c1 * s2 * c3 - s1 * c2 * s3,
    c1 * c2 * s3 + s1 * s2 * c3,
    c1 * c2 * c3 - s1 * s2 * s3
  ];
}

export interface Trs {
  translation: Vec3;
  rotation: Quat;
  scale: Vec3;
}

const cross = (a: readonly number[], b: readonly number[]): number[] => [
  a[1] * b[2] - a[2] * b[1],
  a[2] * b[0] - a[0] * b[2],
  a[0] * b[1] - a[1] * b[0]
];

/**
 * The rotation part of `m` as three unit columns, flattened. A zero-scale
 * axis leaves its column empty, so it is rebuilt from the other two; with two
 * or more empty columns the rotation is unknowable and becomes the identity.
 */
function rotationColumns(m: readonly number[], scale: Vec3): number[] {
  const columns = [0, 1, 2].map((axis) =>
    [0, 1, 2].map((row) =>
      scale[axis] === 0 ? 0 : (m[axis * 4 + row] ?? 0) / scale[axis]
    )
  );
  const empty = [0, 1, 2].filter((axis) => scale[axis] === 0);
  if (empty.length >= 2) {
    return [1, 0, 0, 0, 1, 0, 0, 0, 1];
  }
  if (empty.length === 1) {
    const axis = empty[0];
    columns[axis] = cross(columns[(axis + 1) % 3], columns[(axis + 2) % 3]);
  }
  return columns.flat();
}

/** Decompose a column-major glTF 4x4 matrix into translation/rotation/scale. */
export function decomposeMatrix(m: readonly number[]): Trs {
  const translation: Vec3 = [m[12] ?? 0, m[13] ?? 0, m[14] ?? 0];
  const sx = Math.hypot(m[0] ?? 0, m[1] ?? 0, m[2] ?? 0);
  const sy = Math.hypot(m[4] ?? 0, m[5] ?? 0, m[6] ?? 0);
  const sz = Math.hypot(m[8] ?? 0, m[9] ?? 0, m[10] ?? 0);
  // A negative determinant means one axis is mirrored; glTF puts the flip on X.
  const det =
    (m[0] ?? 0) * ((m[5] ?? 0) * (m[10] ?? 0) - (m[6] ?? 0) * (m[9] ?? 0)) -
    (m[4] ?? 0) * ((m[1] ?? 0) * (m[10] ?? 0) - (m[2] ?? 0) * (m[9] ?? 0)) +
    (m[8] ?? 0) * ((m[1] ?? 0) * (m[6] ?? 0) - (m[2] ?? 0) * (m[5] ?? 0));
  const scale: Vec3 = [det < 0 ? -sx : sx, sy, sz];

  const r = rotationColumns(m, scale);
  const trace = r[0] + r[4] + r[8];
  let rotation: Quat;
  if (trace > 0) {
    const s = 0.5 / Math.sqrt(trace + 1);
    rotation = [
      (r[5] - r[7]) * s,
      (r[6] - r[2]) * s,
      (r[1] - r[3]) * s,
      0.25 / s
    ];
  } else if (r[0] > r[4] && r[0] > r[8]) {
    const s = 2 * Math.sqrt(1 + r[0] - r[4] - r[8]);
    rotation = [
      0.25 * s,
      (r[3] + r[1]) / s,
      (r[6] + r[2]) / s,
      (r[5] - r[7]) / s
    ];
  } else if (r[4] > r[8]) {
    const s = 2 * Math.sqrt(1 + r[4] - r[0] - r[8]);
    rotation = [
      (r[3] + r[1]) / s,
      0.25 * s,
      (r[7] + r[5]) / s,
      (r[6] - r[2]) / s
    ];
  } else {
    const s = 2 * Math.sqrt(1 + r[8] - r[0] - r[4]);
    rotation = [
      (r[6] + r[2]) / s,
      (r[7] + r[5]) / s,
      0.25 * s,
      (r[1] - r[3]) / s
    ];
  }
  return { translation, rotation, scale };
}

/** A column-major 4x4 matrix from translation, unit quaternion and scale. */
export function composeMatrix(t: Vec3, q: Quat, s: Vec3): number[] {
  const length = Math.hypot(q[0], q[1], q[2], q[3]) || 1;
  const [x, y, z, w] = [q[0] / length, q[1] / length, q[2] / length, q[3] / length];
  const x2 = x + x;
  const y2 = y + y;
  const z2 = z + z;
  const xx = x * x2;
  const xy = x * y2;
  const xz = x * z2;
  const yy = y * y2;
  const yz = y * z2;
  const zz = z * z2;
  const wx = w * x2;
  const wy = w * y2;
  const wz = w * z2;
  return [
    (1 - (yy + zz)) * s[0], (xy + wz) * s[0], (xz - wy) * s[0], 0,
    (xy - wz) * s[1], (1 - (xx + zz)) * s[1], (yz + wx) * s[1], 0,
    (xz + wy) * s[2], (yz - wx) * s[2], (1 - (xx + yy)) * s[2], 0,
    t[0], t[1], t[2], 1
  ];
}

/** `a * b` for column-major 4x4 matrices. */
export function multiplyMatrices(a: readonly number[], b: readonly number[]): number[] {
  const out = new Array<number>(16).fill(0);
  for (let col = 0; col < 4; col += 1) {
    for (let row = 0; row < 4; row += 1) {
      let sum = 0;
      for (let k = 0; k < 4; k += 1) {
        sum += a[k * 4 + row] * b[col * 4 + k];
      }
      out[col * 4 + row] = sum;
    }
  }
  return out;
}

/** Apply a column-major 4x4 matrix to a point. */
export function transformPoint(m: readonly number[], p: Vec3): Vec3 {
  return [
    m[0] * p[0] + m[4] * p[1] + m[8] * p[2] + m[12],
    m[1] * p[0] + m[5] * p[1] + m[9] * p[2] + m[13],
    m[2] * p[0] + m[6] * p[1] + m[10] * p[2] + m[14]
  ];
}

/**
 * The rotation that aims a node's -Z axis from `eye` at `target` with +Y up:
 * the way a glTF camera or light looks. Null when the two points coincide.
 */
export function lookAtQuaternion(eye: Vec3, target: Vec3): Quat | null {
  let z: number[] = [eye[0] - target[0], eye[1] - target[1], eye[2] - target[2]];
  const distance = Math.hypot(z[0], z[1], z[2]);
  if (!(distance > 0) || !Number.isFinite(distance)) {
    return null;
  }
  z = z.map((value) => value / distance);
  let x = cross([0, 1, 0], z);
  let xLength = Math.hypot(x[0], x[1], x[2]);
  if (xLength <= 1e-12) {
    // Looking straight up or down leaves no horizon to level against, so fall
    // back to a horizontal reference axis without perturbing the view direction.
    const fallbackUp: Vec3 = z[1] > 0 ? [0, 0, -1] : [0, 0, 1];
    x = cross(fallbackUp, z);
    xLength = Math.hypot(x[0], x[1], x[2]);
  }
  x = x.map((value) => value / xLength);
  const y = cross(z, x);
  return decomposeMatrix([
    x[0], x[1], x[2], 0,
    y[0], y[1], y[2], 0,
    z[0], z[1], z[2], 0,
    0, 0, 0, 1
  ]).rotation;
}

const srgbToLinear = (channel: number): number =>
  channel <= 0.04045 ? channel / 12.92 : ((channel + 0.055) / 1.055) ** 2.4;

const linearToSrgb = (channel: number): number =>
  channel <= 0.0031308 ? channel * 12.92 : 1.055 * channel ** (1 / 2.4) - 0.055;

/**
 * Parse a CSS hex color (`#rgb`, `#rrggbb`, with or without the `#`) into a
 * linear-space RGB triple. Returns null when the string is not a hex color.
 */
export function hexToLinearRgb(hex: string): Vec3 | null {
  const raw = hex.trim().replace(/^#/, "");
  const expanded =
    raw.length === 3
      ? raw
          .split("")
          .map((c) => c + c)
          .join("")
      : raw;
  if (!/^[0-9a-fA-F]{6}$/.test(expanded)) {
    return null;
  }
  const value = Number.parseInt(expanded, 16);
  return [
    srgbToLinear(((value >> 16) & 0xff) / 255),
    srgbToLinear(((value >> 8) & 0xff) / 255),
    srgbToLinear((value & 0xff) / 255)
  ];
}

/** A linear-space RGB triple as a lowercase `#rrggbb` string. */
export function linearRgbToHex(rgb: readonly number[]): string {
  const channel = (value: number): string =>
    Math.round(clamp(linearToSrgb(clamp(value, 0, 1)), 0, 1) * 255)
      .toString(16)
      .padStart(2, "0");
  return `#${channel(rgb[0] ?? 0)}${channel(rgb[1] ?? 0)}${channel(rgb[2] ?? 0)}`;
}

/** Round to six decimals so serialized transforms stay readable. */
export const round6 = (value: number): number =>
  Number.isFinite(value) ? Math.round(value * 1e6) / 1e6 : 0;

/** The Hamilton product `a * b`: rotate by `b`, then by `a`. */
export function multiplyQuaternions(a: Quat, b: Quat): Quat {
  return [
    a[3] * b[0] + a[0] * b[3] + a[1] * b[2] - a[2] * b[1],
    a[3] * b[1] - a[0] * b[2] + a[1] * b[3] + a[2] * b[0],
    a[3] * b[2] + a[0] * b[1] - a[1] * b[0] + a[2] * b[3],
    a[3] * b[3] - a[0] * b[0] - a[1] * b[1] - a[2] * b[2]
  ];
}

/** The rotation of `angleDeg` degrees about a unit axis. */
export function axisAngleQuaternion(axis: Vec3, angleDeg: number): Quat {
  const half = angleDeg * RAD * 0.5;
  const s = Math.sin(half);
  return [axis[0] * s, axis[1] * s, axis[2] * s, Math.cos(half)];
}

/** The shortest rotation that turns unit vector `from` onto unit vector `to`. */
export function rotationBetween(from: Vec3, to: Vec3): Quat {
  const dot = from[0] * to[0] + from[1] * to[1] + from[2] * to[2];
  if (dot < -0.999999) {
    // Opposite vectors: turn half a circle about any axis normal to `from`.
    const axis: Vec3 = Math.abs(from[0]) < 0.9 ? [0, -from[2], from[1]] : [-from[1], from[0], 0];
    const n = Math.hypot(...axis);
    return [axis[0] / n, axis[1] / n, axis[2] / n, 0];
  }
  const q: Quat = [
    from[1] * to[2] - from[2] * to[1],
    from[2] * to[0] - from[0] * to[2],
    from[0] * to[1] - from[1] * to[0],
    1 + dot
  ];
  const n = Math.hypot(...q);
  return [q[0] / n, q[1] / n, q[2] / n, q[3] / n];
}

/** The inverse of a column-major affine 4x4 matrix. Throws on a singular one. */
export function invertAffineMatrix(m: readonly number[]): number[] {
  const [a, b, c, d, e, f, g, h, i] = [m[0], m[4], m[8], m[1], m[5], m[9], m[2], m[6], m[10]];
  const A = e * i - f * h;
  const B = f * g - d * i;
  const C = d * h - e * g;
  const det = a * A + b * B + c * C;
  if (!Number.isFinite(det) || Math.abs(det) < 1e-12) {
    throw new Error("The matrix has no inverse: it scales an axis to zero.");
  }
  const r = [
    A / det, (c * h - b * i) / det, (b * f - c * e) / det,
    B / det, (a * i - c * g) / det, (c * d - a * f) / det,
    C / det, (b * g - a * h) / det, (a * e - b * d) / det
  ];
  const t: Vec3 = [m[12], m[13], m[14]];
  const tx = -(r[0] * t[0] + r[1] * t[1] + r[2] * t[2]);
  const ty = -(r[3] * t[0] + r[4] * t[1] + r[5] * t[2]);
  const tz = -(r[6] * t[0] + r[7] * t[1] + r[8] * t[2]);
  return [r[0], r[3], r[6], 0, r[1], r[4], r[7], 0, r[2], r[5], r[8], 0, tx, ty, tz, 1];
}
