/**
 * Shared smoothed quadratic Bézier ink curve geometry, rendering helpers, and
 * exact curve hit-testing used by SVG ink nodes and 2D canvas capture.
 */

export const INK_WIDTH = 4;

export interface InkPoint {
  readonly x: number;
  readonly y: number;
}

export type InkCurveSegment =
  | {
      readonly kind: "line";
      readonly from: InkPoint;
      readonly to: InkPoint;
    }
  | {
      readonly kind: "quad";
      readonly from: InkPoint;
      readonly control: InkPoint;
      readonly to: InkPoint;
    };

export interface InkCurve {
  readonly start: InkPoint | null;
  readonly segments: readonly InkCurveSegment[];
}

export interface Canvas2DPathTarget {
  beginPath(): void;
  moveTo(x: number, y: number): void;
  lineTo(x: number, y: number): void;
  quadraticCurveTo(cpx: number, cpy: number, x: number, y: number): void;
}

/**
 * Builds the smoothed quadratic Bézier segment sequence for a polyline of
 * local ink points. Midpoints between consecutive interior points become the
 * quadratic segment endpoints so adjacent segments share C1 tangents.
 */
export const buildInkCurve = (
  points: readonly (readonly [number, number])[]
): InkCurve => {
  if (points.length === 0) {
    return { start: null, segments: [] };
  }
  const start: InkPoint = { x: points[0][0], y: points[0][1] };
  if (points.length === 1) {
    return { start, segments: [] };
  }
  if (points.length === 2) {
    return {
      start,
      segments: [
        {
          kind: "line",
          from: start,
          to: { x: points[1][0], y: points[1][1] }
        }
      ]
    };
  }

  const segments: InkCurveSegment[] = [];
  let current = start;
  for (let i = 1; i < points.length - 1; i++) {
    const control: InkPoint = { x: points[i][0], y: points[i][1] };
    const nextX = points[i + 1][0];
    const nextY = points[i + 1][1];
    const to: InkPoint = {
      x: (control.x + nextX) / 2,
      y: (control.y + nextY) / 2
    };
    segments.push({ kind: "quad", from: current, control, to });
    current = to;
  }

  const last = points[points.length - 1];
  segments.push({
    kind: "line",
    from: current,
    to: { x: last[0], y: last[1] }
  });
  return { start, segments };
};

/** Serializes the smoothed ink curve into an SVG `<path d>` string. */
export const inkPath = (
  points: readonly (readonly [number, number])[]
): string => {
  const curve = buildInkCurve(points);
  if (!curve.start) {
    return "";
  }
  let d = `M ${curve.start.x} ${curve.start.y}`;
  for (const segment of curve.segments) {
    if (segment.kind === "quad") {
      d += ` Q ${segment.control.x} ${segment.control.y} ${segment.to.x} ${segment.to.y}`;
    } else {
      d += ` L ${segment.to.x} ${segment.to.y}`;
    }
  }
  return d;
};

/**
 * Traces the smoothed ink curve onto a 2D canvas context. Returns false when
 * the stroke has fewer than two points and nothing should be stroked.
 */
export const traceInkCurve = (
  ctx: Canvas2DPathTarget,
  points: readonly (readonly [number, number])[],
  origin: InkPoint = { x: 0, y: 0 }
): boolean => {
  const curve = buildInkCurve(points);
  if (!curve.start || curve.segments.length === 0) {
    return false;
  }
  ctx.beginPath();
  ctx.moveTo(origin.x + curve.start.x, origin.y + curve.start.y);
  for (const segment of curve.segments) {
    if (segment.kind === "quad") {
      ctx.quadraticCurveTo(
        origin.x + segment.control.x,
        origin.y + segment.control.y,
        origin.x + segment.to.x,
        origin.y + segment.to.y
      );
    } else {
      ctx.lineTo(origin.x + segment.to.x, origin.y + segment.to.y);
    }
  }
  return true;
};

export const evaluateQuadBezier = (
  from: InkPoint,
  control: InkPoint,
  to: InkPoint,
  t: number
): InkPoint => {
  const mt = 1 - t;
  return {
    x: mt * mt * from.x + 2 * mt * t * control.x + t * t * to.x,
    y: mt * mt * from.y + 2 * mt * t * control.y + t * t * to.y
  };
};

/**
 * Adaptively samples the smoothed ink curve so the chord deviation from any
 * quadratic segment never exceeds `maxCanvasError` canvas units.
 */
export const sampleInkCurve = (
  points: readonly (readonly [number, number])[],
  maxCanvasError = 0.25
): InkPoint[] => {
  const curve = buildInkCurve(points);
  if (!curve.start) {
    return [];
  }
  const safeError =
    Number.isFinite(maxCanvasError) && maxCanvasError > 1e-4
      ? maxCanvasError
      : 0.25;
  const sampled: InkPoint[] = [curve.start];
  for (const segment of curve.segments) {
    if (segment.kind === "line") {
      sampled.push(segment.to);
      continue;
    }
    const bx = segment.to.x - 2 * segment.control.x + segment.from.x;
    const by = segment.to.y - 2 * segment.control.y + segment.from.y;
    // Exact max chord deviation for a quadratic Bézier is ||P0 - 2P1 + P2|| / 4.
    const flatness = 0.25 * Math.hypot(bx, by);
    const steps = Math.max(
      1,
      Math.min(256, Math.ceil(Math.sqrt(flatness / safeError)))
    );
    for (let step = 1; step <= steps; step++) {
      sampled.push(
        evaluateQuadBezier(
          segment.from,
          segment.control,
          segment.to,
          step / steps
        )
      );
    }
  }
  return sampled;
};

const distanceToSegment = (
  point: InkPoint,
  from: InkPoint,
  to: InkPoint
): number => {
  const dx = to.x - from.x;
  const dy = to.y - from.y;
  const lenSq = dx * dx + dy * dy;
  if (lenSq <= 1e-9) {
    return Math.hypot(point.x - from.x, point.y - from.y);
  }
  const t = Math.max(
    0,
    Math.min(1, ((point.x - from.x) * dx + (point.y - from.y) * dy) / lenSq)
  );
  return Math.hypot(point.x - (from.x + t * dx), point.y - (from.y + t * dy));
};

/**
 * Exact minimum Euclidean distance from `point` to the quadratic Bézier
 * segment `(from, control, to)` by solving the stationary-point cubic
 * `(B(t) - point) · B'(t) = 0` on `t in [0, 1]`.
 */
export const distanceToQuadBezier = (
  point: InkPoint,
  from: InkPoint,
  control: InkPoint,
  to: InkPoint
): number => {
  const ax = control.x - from.x;
  const ay = control.y - from.y;
  const bx = to.x - 2 * control.x + from.x;
  const by = to.y - 2 * control.y + from.y;

  // Nearly straight quadratic: max deviation from chord is < 1e-4 canvas units.
  const flatness = 0.25 * Math.hypot(bx, by);
  if (flatness < 1e-4) {
    return distanceToSegment(point, from, to);
  }

  const mx = from.x - point.x;
  const my = from.y - point.y;

  const c3 = bx * bx + by * by;
  const c2 = 3 * (ax * bx + ay * by);
  const c1 = 2 * (ax * ax + ay * ay) + (mx * bx + my * by);
  const c0 = mx * ax + my * ay;

  const maxCoeff = Math.max(Math.abs(c2), Math.abs(c1), Math.abs(c0), 1);
  if (c3 <= 1e-12 * maxCoeff) {
    return distanceToSegment(point, from, to);
  }

  const a = c2 / c3;
  const b = c1 / c3;
  const c = c0 / c3;

  const a3 = a / 3;
  const p = b - a * a3;
  const q = (2 * a * a * a) / 27 - a3 * b + c;
  const halfQ = q * 0.5;
  const thirdP = p / 3;
  const disc = halfQ * halfQ + thirdP * thirdP * thirdP;
  const discScale = Math.max(
    Math.abs(halfQ * halfQ),
    Math.abs(thirdP * thirdP * thirdP),
    1
  );

  const roots: number[] = [];
  if (disc > 1e-12 * discScale) {
    const sqrtDisc = Math.sqrt(disc);
    roots.push(
      Math.cbrt(-halfQ + sqrtDisc) + Math.cbrt(-halfQ - sqrtDisc) - a3
    );
  } else if (disc < -1e-12 * discScale && p < 0) {
    const r = Math.sqrt(-thirdP);
    const cosArg = Math.max(-1, Math.min(1, -halfQ / (r * r * r)));
    const theta = Math.acos(cosArg);
    const twoR = 2 * r;
    roots.push(
      twoR * Math.cos(theta / 3) - a3,
      twoR * Math.cos((theta + 2 * Math.PI) / 3) - a3,
      twoR * Math.cos((theta + 4 * Math.PI) / 3) - a3
    );
  } else {
    const u = Math.cbrt(-halfQ);
    roots.push(2 * u - a3, -u - a3);
  }

  let best = Math.min(
    Math.hypot(point.x - from.x, point.y - from.y),
    Math.hypot(point.x - to.x, point.y - to.y)
  );

  for (const rawT of roots) {
    if (!Number.isFinite(rawT)) {
      continue;
    }
    let t = Math.max(0, Math.min(1, rawT));
    // Two Newton steps polish near-degenerate cubic roots while staying in [0, 1].
    for (let iter = 0; iter < 2; iter++) {
      const f = ((c3 * t + c2) * t + c1) * t + c0;
      const df = (3 * c3 * t + 2 * c2) * t + c1;
      if (Math.abs(df) <= 1e-12) {
        break;
      }
      const next = Math.max(0, Math.min(1, t - f / df));
      const nextF = ((c3 * next + c2) * next + c1) * next + c0;
      if (Math.abs(nextF) <= Math.abs(f)) {
        t = next;
      } else {
        break;
      }
    }
    const candidate = evaluateQuadBezier(from, control, to, t);
    const dist = Math.hypot(point.x - candidate.x, point.y - candidate.y);
    if (dist < best) {
      best = dist;
    }
  }

  return best;
};

/** Exact minimum distance in canvas units from `localPoint` to the ink curve. */
export const distanceToInkCurve = (
  points: readonly (readonly [number, number])[],
  localPoint: InkPoint
): number => {
  const curve = buildInkCurve(points);
  if (!curve.start) {
    return Number.POSITIVE_INFINITY;
  }
  if (curve.segments.length === 0) {
    return Math.hypot(
      localPoint.x - curve.start.x,
      localPoint.y - curve.start.y
    );
  }
  let best = Number.POSITIVE_INFINITY;
  for (const segment of curve.segments) {
    const dist =
      segment.kind === "quad"
        ? distanceToQuadBezier(
            localPoint,
            segment.from,
            segment.control,
            segment.to
          )
        : distanceToSegment(localPoint, segment.from, segment.to);
    if (dist < best) {
      best = dist;
    }
  }
  return best;
};

/**
 * Exact stroke hit-test matching the rendered smoothed quadratic Bézier curve
 * at any zoom level with tolerance `Math.max(6 / zoom, strokeWidth / 2)`.
 */
export const hitTestInkStroke = (
  points: readonly (readonly [number, number])[],
  localPoint: InkPoint,
  strokeWidth = INK_WIDTH,
  zoom = 1
): boolean => {
  if (points.length === 0) {
    return false;
  }
  const safeZoom = Number.isFinite(zoom) && zoom > 0 ? zoom : 1;
  const tolerance = Math.max(6 / safeZoom, strokeWidth / 2);
  return distanceToInkCurve(points, localPoint) <= tolerance;
};
