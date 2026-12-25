import { readFileSync } from './fs.mjs';

const codec = () => globalThis.__host.image;
const bytes = (input) => {
  if (typeof input === 'string') return readFileSync(input);
  if (!(input instanceof Uint8Array)) throw new Error('Native sharp requires image bytes or a granted file path');
  return input;
};

const RESIZE_FITS = new Set(['fill', 'contain', 'cover', 'inside', 'outside']);
const RESIZE_KERNELS = new Set(['nearest', 'linear', 'cubic', 'mitchell', 'lanczos2', 'lanczos3']);
const RESIZE_POSITIONS = new Map([
  ['centre', 'centre'],
  ['center', 'centre'],
  ['top', 'top'],
  ['north', 'north'],
  ['right top', 'right top'],
  ['northeast', 'northeast'],
  ['right', 'right'],
  ['east', 'east'],
  ['right bottom', 'right bottom'],
  ['southeast', 'southeast'],
  ['bottom', 'bottom'],
  ['south', 'south'],
  ['left bottom', 'left bottom'],
  ['southwest', 'southwest'],
  ['left', 'left'],
  ['west', 'west'],
  ['left top', 'left top'],
  ['northwest', 'northwest'],
  [0, 'centre'],
  [1, 'north'],
  [2, 'east'],
  [3, 'south'],
  [4, 'west'],
  [5, 'northeast'],
  [6, 'southeast'],
  [7, 'southwest'],
  [8, 'northwest']
]);

/**
 * The sharp chains used by image nodes, evaluated by native libvips. metadata
 * and toBuffer copy their inputs at the call and run on the run's CPU lane.
 */
export async function loadSharp() {
  return (input, options = {}) => {
    const spec = { raw: options.raw, create: input?.create };
    if (options.density !== undefined) spec.density = options.density;
    const overlays = [];
    const source = () => spec.create ? new Uint8Array() : bytes(input);
    const pipeline = {
      metadata: async () => codec().metadata(source(), JSON.stringify(spec)),
      resize: (widthOrOptions, height, options = {}) => {
        let width = widthOrOptions;
        let opts = options;
        if (widthOrOptions !== null && typeof widthOrOptions === 'object') {
          opts = widthOrOptions;
          width = opts.width;
          height = opts.height;
        } else if (opts !== null && typeof opts === 'object') {
          if (opts.width !== undefined) width = opts.width;
          if (opts.height !== undefined) height = opts.height;
        }
        const fit = opts.fit ?? 'cover';
        if (!RESIZE_FITS.has(fit)) {
          throw new Error(`Native sharp resize supports fit: fill, contain, cover, inside, outside (got ${String(fit)})`);
        }
        const resizeSpec = { fit };
        if (width !== undefined && width !== null) resizeSpec.width = width;
        if (height !== undefined && height !== null) resizeSpec.height = height;
        if (opts.kernel !== undefined) {
          if (!RESIZE_KERNELS.has(opts.kernel)) {
            throw new Error(`Native sharp resize supports kernel: nearest, linear, cubic, mitchell, lanczos2, lanczos3 (got ${String(opts.kernel)})`);
          }
          resizeSpec.kernel = opts.kernel;
        }
        if (opts.position !== undefined) {
          const normalized = RESIZE_POSITIONS.get(opts.position);
          if (!normalized) {
            throw new Error(`Native sharp resize unsupported position: ${String(opts.position)}`);
          }
          resizeSpec.position = normalized;
        }
        if (opts.withoutEnlargement !== undefined) {
          if (typeof opts.withoutEnlargement !== 'boolean') {
            throw new Error(`Native sharp resize withoutEnlargement must be boolean (got ${String(opts.withoutEnlargement)})`);
          }
          resizeSpec.withoutEnlargement = opts.withoutEnlargement;
        }
        if (opts.withoutReduction !== undefined) {
          if (typeof opts.withoutReduction !== 'boolean') {
            throw new Error(`Native sharp resize withoutReduction must be boolean (got ${String(opts.withoutReduction)})`);
          }
          resizeSpec.withoutReduction = opts.withoutReduction;
        }
        if (opts.background !== undefined) resizeSpec.background = opts.background;
        spec.resize = resizeSpec;
        return pipeline;
      },
      greyscale: () => { spec.greyscale = true; return pipeline; },
      ensureAlpha: () => { spec.ensureAlpha = true; return pipeline; },
      removeAlpha: () => { spec.removeAlpha = true; return pipeline; },
      toColourspace: (space) => {
        if (space !== 'srgb') throw new Error('Native sharp supports srgb colourspace');
        return pipeline;
      },
      extract: (rect) => {
        if (!spec.resize) {
          spec.extractBefore = rect;
        } else {
          spec.extractAfter = rect;
        }
        return pipeline;
      },
      composite: (layers) => {
        for (const layer of layers) {
          if (layer.blend && layer.blend !== 'over') throw new Error('Native sharp supports over compositing');
          if (Object.keys(layer).some(k => !['input', 'blend'].includes(k))) throw new Error('Unsupported native sharp composite option');
          overlays.push(bytes(layer.input));
        }
        return pipeline;
      },
      png: (options = {}) => {
        spec.format = 'png';
        delete spec.png;
        if (options !== undefined && options !== null) {
          if (typeof options !== 'object') throw new Error('Native sharp png options must be an object');
          const pngSpec = {};
          if (options.compressionLevel !== undefined) pngSpec.compressionLevel = options.compressionLevel;
          if (options.palette !== undefined) pngSpec.palette = options.palette;
          if (Object.keys(pngSpec).length > 0) spec.png = pngSpec;
        }
        return pipeline;
      },
      jpeg: (options = {}) => {
        spec.format = 'jpeg';
        delete spec.jpeg;
        if (options !== undefined && options !== null) {
          if (typeof options !== 'object') throw new Error('Native sharp jpeg options must be an object');
          const jpegSpec = {};
          if (options.quality !== undefined) jpegSpec.quality = options.quality;
          if (Object.keys(jpegSpec).length > 0) spec.jpeg = jpegSpec;
        }
        return pipeline;
      },
      webp: (options = {}) => { spec.format = 'webp'; spec.webp = options; return pipeline; },
      raw: () => { spec.format = 'raw'; return pipeline; },
      toBuffer: async (options = {}) => {
        const result = await codec().transform(source(), JSON.stringify(spec), ...overlays);
        const u8 = result.data;
        const data =
          typeof globalThis.Buffer === 'function' && u8 instanceof Uint8Array
            ? globalThis.Buffer.from(u8.buffer, u8.byteOffset, u8.byteLength)
            : u8;
        return options.resolveWithObject ? { ...result, data } : data;
      }
    };
    return pipeline;
  };
}
