// Headless Cairo/Pango Canvas subset used by the timeline rasterizers.
import { readFileSync } from "./fs.mjs";
const host = () => {
  if (!globalThis.__host?.canvas)
    throw new Error("canvas: host capability is not installed");
  return globalThis.__host.canvas;
};
function dimensions(w, h) {
  if (
    !Number.isInteger(w) ||
    !Number.isInteger(h) ||
    w < 1 ||
    h < 1 ||
    w > 16384 ||
    h > 16384 ||
    w * h > 16777216
  )
    throw new RangeError("canvas: invalid dimensions");
}
export class ImageData {
  constructor(data, width, height) {
    if (typeof data === "number") {
      height = width;
      width = data;
      dimensions(width, height);
      data = new Uint8ClampedArray(width * height * 4);
    } else {
      height ??= data.length / (width * 4);
      dimensions(width, height);
      if (
        !(data instanceof Uint8ClampedArray) ||
        data.length !== width * height * 4
      )
        throw new TypeError("canvas: invalid ImageData");
    }
    this.data = data;
    this.width = width;
    this.height = height;
  }
}
const defaults = () => ({
  fillStyle: "#000000",
  strokeStyle: "#000000",
  font: "10px sans-serif",
  textAlign: "start",
  textBaseline: "alphabetic",
  globalAlpha: 1,
  globalCompositeOperation: "source-over",
  lineWidth: 1,
  lineCap: "butt",
  lineJoin: "miter",
  dash: [],
  filter: "none",
  shadowColor: "transparent",
  shadowBlur: 0,
  shadowOffsetX: 0,
  shadowOffsetY: 0,
  imageSmoothingEnabled: true
});
class Gradient {
  constructor(kind, coords) {
    this.kind = kind;
    this.coords = coords;
    this.stops = [];
  }
  addColorStop(offset, color) {
    if (
      !Number.isFinite(offset) ||
      offset < 0 ||
      offset > 1 ||
      this.stops.length >= 256
    )
      throw new RangeError("canvas: invalid gradient stop");
    this.stops.push([offset, String(color)]);
  }
}
function radiusValue(value) {
  if (typeof value === "number") return Number.isFinite(value) ? Math.max(0, value) : 0;
  if (value && typeof value === "object") {
    const rx = Number(value.x ?? 0);
    const ry = Number(value.y ?? 0);
    const r = Math.min(Number.isFinite(rx) ? rx : 0, Number.isFinite(ry) ? ry : 0);
    return Math.max(0, r);
  }
  return 0;
}
function normalizeRadii(radii) {
  if (radii === undefined) return [0, 0, 0, 0];
  if (!Array.isArray(radii)) {
    const r = radiusValue(radii);
    return [r, r, r, r];
  }
  if (radii.length === 0) return [0, 0, 0, 0];
  const r0 = radiusValue(radii[0]);
  if (radii.length === 1) return [r0, r0, r0, r0];
  const r1 = radiusValue(radii[1]);
  if (radii.length === 2) return [r0, r1, r0, r1];
  const r2 = radiusValue(radii[2]);
  if (radii.length === 3) return [r0, r1, r2, r1];
  return [r0, r1, r2, radiusValue(radii[3])];
}
function emitRoundRect(target, x, y, w, h, radii = 0) {
  const x0 = w < 0 ? x + w : x;
  const y0 = h < 0 ? y + h : y;
  const aw = Math.abs(w);
  const ah = Math.abs(h);
  let [tl, tr, br, bl] = normalizeRadii(radii);
  const scale = Math.min(
    1,
    tl + tr > aw && tl + tr > 0 ? aw / (tl + tr) : 1,
    bl + br > aw && bl + br > 0 ? aw / (bl + br) : 1,
    tl + bl > ah && tl + bl > 0 ? ah / (tl + bl) : 1,
    tr + br > ah && tr + br > 0 ? ah / (tr + br) : 1
  );
  tl *= scale;
  tr *= scale;
  br *= scale;
  bl *= scale;
  target.moveTo(x0 + tl, y0);
  target.lineTo(x0 + aw - tr, y0);
  if (tr > 0) target.arcTo(x0 + aw, y0, x0 + aw, y0 + tr, tr);
  target.lineTo(x0 + aw, y0 + ah - br);
  if (br > 0) target.arcTo(x0 + aw, y0 + ah, x0 + aw - br, y0 + ah, br);
  target.lineTo(x0 + bl, y0 + ah);
  if (bl > 0) target.arcTo(x0, y0 + ah, x0, y0 + ah - bl, bl);
  target.lineTo(x0, y0 + tl);
  if (tl > 0) target.arcTo(x0, y0, x0 + tl, y0, tl);
  target.closePath();
}
function parseSvgPath(target, d) {
  const tokens = String(d).match(/[a-zA-Z]|[-+]?(?:\d+\.?\d*|\.\d+)(?:[eE][-+]?\d+)?/g);
  if (!tokens) return;
  let i = 0;
  let cmd = "";
  let cx = 0, cy = 0, sx = 0, sy = 0;
  let lastCx = 0, lastCy = 0, lastCmd = "";
  const next = () => Number(tokens[i++]);
  const hasNum = () => i < tokens.length && !/^[a-zA-Z]$/.test(tokens[i]);
  while (i < tokens.length) {
    if (/^[a-zA-Z]$/.test(tokens[i])) cmd = tokens[i++];
    const rel = cmd === cmd.toLowerCase();
    const op = cmd.toUpperCase();
    if (op === "Z") {
      target.closePath();
      cx = sx; cy = sy;
      lastCmd = op;
      continue;
    }
    if (!hasNum()) break;
    if (op === "M") {
      const x = next() + (rel ? cx : 0), y = next() + (rel ? cy : 0);
      target.moveTo(x, y);
      cx = sx = x; cy = sy = y;
      cmd = rel ? "l" : "L";
      lastCmd = op;
    } else if (op === "L") {
      const x = next() + (rel ? cx : 0), y = next() + (rel ? cy : 0);
      target.lineTo(x, y);
      cx = x; cy = y;
      lastCmd = op;
    } else if (op === "H") {
      const x = next() + (rel ? cx : 0);
      target.lineTo(x, cy);
      cx = x;
      lastCmd = op;
    } else if (op === "V") {
      const y = next() + (rel ? cy : 0);
      target.lineTo(cx, y);
      cy = y;
      lastCmd = op;
    } else if (op === "C") {
      const x1 = next() + (rel ? cx : 0), y1 = next() + (rel ? cy : 0);
      const x2 = next() + (rel ? cx : 0), y2 = next() + (rel ? cy : 0);
      const x = next() + (rel ? cx : 0), y = next() + (rel ? cy : 0);
      target.bezierCurveTo(x1, y1, x2, y2, x, y);
      lastCx = x2; lastCy = y2; cx = x; cy = y;
      lastCmd = op;
    } else if (op === "S") {
      const x1 = lastCmd === "C" || lastCmd === "S" ? 2 * cx - lastCx : cx;
      const y1 = lastCmd === "C" || lastCmd === "S" ? 2 * cy - lastCy : cy;
      const x2 = next() + (rel ? cx : 0), y2 = next() + (rel ? cy : 0);
      const x = next() + (rel ? cx : 0), y = next() + (rel ? cy : 0);
      target.bezierCurveTo(x1, y1, x2, y2, x, y);
      lastCx = x2; lastCy = y2; cx = x; cy = y;
      lastCmd = op;
    } else if (op === "Q") {
      const x1 = next() + (rel ? cx : 0), y1 = next() + (rel ? cy : 0);
      const x = next() + (rel ? cx : 0), y = next() + (rel ? cy : 0);
      target.quadraticCurveTo(x1, y1, x, y);
      lastCx = x1; lastCy = y1; cx = x; cy = y;
      lastCmd = op;
    } else if (op === "T") {
      const x1 = lastCmd === "Q" || lastCmd === "T" ? 2 * cx - lastCx : cx;
      const y1 = lastCmd === "Q" || lastCmd === "T" ? 2 * cy - lastCy : cy;
      const x = next() + (rel ? cx : 0), y = next() + (rel ? cy : 0);
      target.quadraticCurveTo(x1, y1, x, y);
      lastCx = x1; lastCy = y1; cx = x; cy = y;
      lastCmd = op;
    } else if (op === "A") {
      next(); next(); next(); next(); next();
      const x = next() + (rel ? cx : 0), y = next() + (rel ? cy : 0);
      target.lineTo(x, y);
      cx = x; cy = y;
      lastCmd = op;
    } else {
      break;
    }
  }
}
export class Path2D {
  constructor(source) {
    this._ops = [];
    if (source instanceof Path2D) {
      this._ops = source._ops.map(([op, args]) => [op, [...args]]);
    } else if (typeof source === "string" && source) {
      parseSvgPath(this, source);
    }
  }
  moveTo(x, y) { this._ops.push(["moveTo", [x, y]]); }
  lineTo(x, y) { this._ops.push(["lineTo", [x, y]]); }
  bezierCurveTo(cp1x, cp1y, cp2x, cp2y, x, y) {
    this._ops.push(["bezierCurveTo", [cp1x, cp1y, cp2x, cp2y, x, y]]);
  }
  quadraticCurveTo(cpx, cpy, x, y) {
    this._ops.push(["quadraticCurveTo", [cpx, cpy, x, y]]);
  }
  arc(x, y, r, startAngle, endAngle, ccw = false) {
    this._ops.push(["arc", [x, y, r, startAngle, endAngle, ccw]]);
  }
  arcTo(x1, y1, x2, y2, r) {
    this._ops.push(["arcTo", [x1, y1, x2, y2, r]]);
  }
  ellipse(x, y, rx, ry, rotation, startAngle, endAngle, ccw = false) {
    this._ops.push(["ellipse", [x, y, rx, ry, rotation, startAngle, endAngle, ccw]]);
  }
  rect(x, y, w, h) {
    this._ops.push(["rect", [x, y, w, h]]);
  }
  roundRect(x, y, w, h, radii = 0) {
    emitRoundRect(this, x, y, w, h, radii);
  }
  closePath() { this._ops.push(["closePath", []]); }
  addPath(path, transform) {
    if (!(path instanceof Path2D)) throw new TypeError("canvas: addPath requires a Path2D");
    const cloned = path._ops.map(([op, args]) => [op, [...args]]);
    if (transform && typeof transform === "object") {
      const m = [
        Number(transform.a ?? 1),
        Number(transform.b ?? 0),
        Number(transform.c ?? 0),
        Number(transform.d ?? 1),
        Number(transform.e ?? 0),
        Number(transform.f ?? 0)
      ];
      this._ops.push(["addPath", [cloned, m]]);
    } else {
      this._ops.push(...cloned);
    }
  }
}
class Context2D {
  constructor(canvas) {
    this.canvas = canvas;
    this.state = defaults();
    this.stack = [];
  }
  call(op, args) {
    return this.canvas._native.call(op, args, this.state);
  }
  save() {
    if (this.stack.length >= 256)
      throw new RangeError("canvas: save limit exceeded");
    this.call("save", []);
    this.stack.push({ ...this.state, dash: [...this.state.dash] });
  }
  restore() {
    if (!this.stack.length) return;
    this.call("restore", []);
    this.state = this.stack.pop();
  }
  resetTransform() {
    this.setTransform(1, 0, 0, 1, 0, 0);
  }
  setLineDash(dash) {
    if (
      !Array.isArray(dash) ||
      dash.length > 256 ||
      dash.some((n) => !Number.isFinite(n) || n < 0)
    )
      throw new RangeError("canvas: invalid dash");
    this.state.dash = dash.length % 2 ? [...dash, ...dash] : [...dash];
  }
  getLineDash() {
    return [...this.state.dash];
  }
  arc(x, y, r, a, b, ccw = false) {
    this.ellipse(x, y, r, r, 0, a, b, ccw);
  }
  roundRect(x, y, w, h, radii = 0) {
    emitRoundRect(this, x, y, w, h, radii);
  }
  _replayPath(path) {
    this.beginPath();
    const replay = (ops) => {
      for (const [op, args] of ops) {
        if (op === "addPath") {
          const [subOps, matrix] = args;
          if (matrix) {
            this.save();
            this.transform(...matrix);
            replay(subOps);
            this.restore();
          } else {
            replay(subOps);
          }
        } else {
          this[op](...args);
        }
      }
    };
    replay(path._ops);
  }
  fill(pathOrRule, maybeRule) {
    if (pathOrRule instanceof Path2D) {
      this._replayPath(pathOrRule);
      return this.call("fill", maybeRule !== undefined ? [maybeRule] : []);
    }
    return this.call("fill", pathOrRule !== undefined ? [pathOrRule] : []);
  }
  clip(pathOrRule, maybeRule) {
    if (pathOrRule instanceof Path2D) {
      this._replayPath(pathOrRule);
      return this.call("clip", maybeRule !== undefined ? [maybeRule] : []);
    }
    return this.call("clip", pathOrRule !== undefined ? [pathOrRule] : []);
  }
  stroke(path) {
    if (path instanceof Path2D) {
      this._replayPath(path);
      return this.call("stroke", []);
    }
    return this.call("stroke", []);
  }
  createLinearGradient(...coords) {
    return new Gradient("linear", coords);
  }
  createRadialGradient(...coords) {
    return new Gradient("radial", coords);
  }
  createImageData(w, h) {
    return new ImageData(w, h);
  }
  getImageData(x, y, w, h) {
    dimensions(w, h);
    if (!Number.isInteger(x) || !Number.isInteger(y))
      throw new RangeError("canvas: invalid pixel origin");
    const all = this.canvas._native.pixels(),
      result = new ImageData(w, h);
    for (let j = 0; j < h; j++)
      for (let i = 0; i < w; i++)
        if (
          x + i >= 0 &&
          y + j >= 0 &&
          x + i < this.canvas.width &&
          y + j < this.canvas.height
        )
          result.data.set(
            all.subarray(
              ((y + j) * this.canvas.width + x + i) * 4,
              ((y + j) * this.canvas.width + x + i) * 4 + 4
            ),
            (j * w + i) * 4
          );
    return result;
  }
  putImageData(image, x, y) {
    this.canvas._native.put(image.data, image.width, image.height, x, y);
  }
  drawImage(image, ...rect) {
    let pixels;
    if (image instanceof Canvas) pixels = image._native.pixels();
    else if (image instanceof Image && image._pixels) pixels = image._pixels;
    else
      throw new TypeError("canvas: drawImage needs a decoded Image or Canvas");
    const w = image.width,
      h = image.height;
    if (rect.length === 2) rect = [0, 0, w, h, ...rect, w, h];
    else if (rect.length === 4) rect = [0, 0, w, h, ...rect];
    else if (rect.length !== 8)
      throw new TypeError("canvas: drawImage arguments");
    this.call("drawImage", [pixels, w, h, ...rect]);
  }
}
for (const key of Object.keys(defaults()))
  Object.defineProperty(Context2D.prototype, key, {
    get() {
      return this.state[key];
    },
    set(v) {
      this.state[key] = v;
    }
  });
for (const name of [
  "translate",
  "scale",
  "rotate",
  "setTransform",
  "transform",
  "beginPath",
  "closePath",
  "moveTo",
  "lineTo",
  "bezierCurveTo",
  "quadraticCurveTo",
  "arcTo",
  "rect",
  "ellipse",
  "fillRect",
  "clearRect",
  "measureText",
  "fillText",
  "strokeText"
])
  Context2D.prototype[name] = function (...args) {
    return this.call(name, args);
  };
export class Canvas {
  constructor(width, height) {
    dimensions(width, height);
    this._width = width;
    this._height = height;
    this._native = host().create(width, height);
    this._context = new Context2D(this);
  }
  get width() {
    return this._width;
  }
  get height() {
    return this._height;
  }
  set width(w) {
    this.resize(w, this.height);
  }
  set height(h) {
    this.resize(this.width, h);
  }
  resize(w, h) {
    dimensions(w, h);
    this._native = host().create(w, h);
    this._width = w;
    this._height = h;
    this._context.state = defaults();
    this._context.stack = [];
  }
  getContext(kind) {
    return kind === "2d" ? this._context : null;
  }
  toBuffer(mime = "image/png") {
    if (mime !== "image/png")
      throw new Error("canvas: only PNG output is supported");
    return globalThis.__host.image.encodePng(
      this._native.pixels(),
      this.width,
      this.height
    );
  }
  // The pixels are copied at the call, so drawing after it does not change
  // the PNG, which is encoded on the run's CPU lane.
  async encode(format = "png") {
    if (format !== "png")
      throw new Error("canvas: only PNG output is supported");
    return this._native.encodePng();
  }
  async convertToBlob(options = {}) {
    const type = options.type ?? "image/png";
    if (type !== "image/png")
      throw new Error("canvas: only PNG output is supported");
    const data = await this._native.encodePng();
    return {
      type,
      size: data.length,
      arrayBuffer: async () =>
        data.buffer.slice(data.byteOffset, data.byteOffset + data.byteLength)
    };
  }
}
export const OffscreenCanvas = Canvas;
export const createCanvas = (w, h) => new Canvas(w, h);
export class Image {
  constructor() {
    this.width = 0;
    this.height = 0;
    this._pixels = null;
  }
  set src(value) {
    const bytes = typeof value === "string" ? readFileSync(value) : value;
    this._decoded(globalThis.__host.image.decode(bytes));
  }
  _decoded(result) {
    this.width = result.width;
    this.height = result.height;
    this._pixels = result.rgba;
    this.onload?.();
  }
  get complete() {
    return !!this._pixels;
  }
  get naturalWidth() {
    return this.width;
  }
  get naturalHeight() {
    return this.height;
  }
}
// Decodes on the run's CPU lane, so a cancel stops a large decode.
export async function loadImage(value) {
  const bytes = typeof value === "string" ? readFileSync(value) : value;
  const image = new Image();
  image._decoded(await globalThis.__host.image.decodeAsync(bytes));
  return image;
}
export const GlobalFonts = {
  registerFromPath(path) {
    return host().registerFont(readFileSync(path));
  },
  register(bytes) {
    return host().registerFont(bytes);
  }
};
export async function loadCanvas() {
  return { createCanvas, Canvas, Image, ImageData, Path2D, loadImage, GlobalFonts };
}
export function installCanvasGlobals() {
  globalThis.OffscreenCanvas ??= OffscreenCanvas;
  globalThis.ImageData ??= ImageData;
  globalThis.Path2D ??= Path2D;
}
